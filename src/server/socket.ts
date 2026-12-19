// The board's live connections, over WebSocket:
//   /api/socket    open pages. They hear "changed" when anything on the server changes, and a page
//                  showing a conversation started from the board watches it: it gets the items that
//                  change as the agent streams them. A socket, not a stream: a page that closes it is
//                  an ordinary close for the reverse proxy, where an aborted stream is logged as a
//                  failed response. Every change from any process reaches it, because it watches
//                  SQLite's data_version.
//   /api/computer  the owner's computer (connector/main.ts): it runs Claude Code and Codex for the
//                  board's conversations and streams what they do back here.
// Both pass Cloudflare Access where the board sits behind it.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import type { SessionAgent } from "../core/conversation.ts";
import type { AgentCommand, FromComputer, Run, RunItem, ToComputer } from "../core/run.ts";
import type { Runs } from "../core/runs.ts";
import { InvalidError, type Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";

/** What a page hears about a conversation it watches. */
export interface RunMessage {
  type: "run";
  run: Run;
  items: RunItem[];
}

interface Computer {
  socket: WebSocket;
  name: string;
  boards: Map<string, string>;
  /** The slash commands each agent offers, as it last said. */
  commands: Map<SessionAgent, AgentCommand[]>;
  /** Each board's project files, for @ in the message field. */
  files: Map<string, string[]>;
}

export class Hub {
  private readonly store: Store;
  private readonly runs: Runs;
  private readonly pages = new WebSocketServer({ noServer: true });
  private readonly computers = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  /** Which conversations each page watches. */
  private readonly watching = new Map<WebSocket, Set<string>>();
  private computer: Computer | null = null;

  constructor(store: Store, runs: Runs) {
    this.store = store;
    this.runs = runs;
    this.pages.on("connection", (socket) => this.page(socket));
    this.computers.on("connection", (socket) => this.connector(socket));
  }

  /** Takes the WebSocket upgrades of an HTTP server and starts telling pages about changes. */
  attach(server: Server, verifyAccess?: (token: string | undefined) => Promise<unknown>) {
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head) => {
      const path = new URL(request.url ?? "/", "http://board").pathname;
      const target = path === "/api/socket" ? this.pages : path === "/api/computer" ? this.computers : null;
      if (!target) return refuse(socket, 404, "Not Found");
      const token = request.headers["cf-access-jwt-assertion"];
      (verifyAccess ? verifyAccess(typeof token === "string" ? token : undefined) : Promise.resolve()).then(
        () => target.handleUpgrade(request, socket, head, (ws) => target.emit("connection", ws)),
        (error: unknown) => refuse(socket, 403, error instanceof AccessDenied ? "Forbidden" : "Access check failed"),
      );
    });

    let version = dataVersion(this.store);
    const timer = setInterval(() => {
      const next = dataVersion(this.store);
      if (next === version) return;
      version = next;
      this.changed();
    }, 500);
    timer.unref();
    // Keeps idle connections open through proxies that drop silent ones.
    const ping = setInterval(() => {
      for (const client of this.pages.clients) client.ping();
      for (const client of this.computers.clients) client.ping();
    }, 30_000);
    ping.unref();
  }

  /** Every open page reads the board again. */
  changed() {
    for (const client of this.pages.clients) if (client.readyState === client.OPEN) client.send("changed");
  }

  /** The computer that runs a board's conversations, while it is connected. */
  online(boardId: string): { name: string; dir: string } | null {
    const dir = this.computer?.boards.get(boardId);
    return this.computer && dir ? { name: this.computer.name, dir } : null;
  }

  /** Sends work to the computer; refused while it is offline. */
  send(boardId: string, message: ToComputer) {
    if (!this.online(boardId)) throw new InvalidError("The computer that runs agents for this board is offline.");
    this.computer!.socket.send(JSON.stringify(message));
  }

  /** A conversation in the archive grew: pages showing it read its new part. */
  sessionChanged(agent: string, sessionId: string) {
    const text = JSON.stringify({ type: "session", agent, sessionId });
    for (const client of this.pages.clients) if (client.readyState === client.OPEN) client.send(text);
  }

  /** Tells the pages watching a conversation what changed in it. */
  runChanged(runId: string, items: RunItem[]) {
    const message: RunMessage = { type: "run", run: this.runs.run(runId), items };
    const text = JSON.stringify(message);
    for (const [socket, runs] of this.watching) if (runs.has(runId) && socket.readyState === socket.OPEN) socket.send(text);
  }

  private page(socket: WebSocket) {
    this.watching.set(socket, new Set());
    socket.on("close", () => this.watching.delete(socket));
    socket.on("message", (data) => {
      let message: { watch?: unknown; since?: unknown; unwatch?: unknown };
      try {
        message = JSON.parse(String(data)) as typeof message;
      } catch {
        return;
      }
      const runs = this.watching.get(socket)!;
      if (typeof message.unwatch === "string") runs.delete(message.unwatch);
      if (typeof message.watch !== "string") return;
      const runId = message.watch;
      try {
        const run = this.runs.run(runId);
        runs.add(runId);
        // What the page missed since the rev it has: nothing is lost across a reconnect.
        const reply: RunMessage = { type: "run", run, items: this.runs.items(runId, typeof message.since === "number" ? message.since : 0) };
        socket.send(JSON.stringify(reply));
      } catch {
        socket.send(JSON.stringify({ type: "gone", run: runId }));
      }
    });
  }

  private connector(socket: WebSocket) {
    let me: Computer | null = null;
    socket.on("message", (data) => {
      let message: FromComputer;
      try {
        message = JSON.parse(String(data)) as FromComputer;
      } catch {
        return;
      }
      if (message.type === "hello") {
        // One computer serves the boards: a new connection takes over from an old one.
        if (this.computer && this.computer.socket !== socket) this.computer.socket.close(4000, "Another computer connected");
        me = { socket, name: message.computer, boards: new Map(message.boards.map((entry) => [entry.board, entry.dir])), commands: new Map(), files: new Map() };
        this.computer = me;
        this.changed();
        return;
      }
      if (!me) return;
      if (message.type === "commands") {
        me.commands.set(message.agent, message.commands);
        return;
      }
      if (message.type === "files") {
        me.files.set(message.board, message.paths);
        return;
      }
      try {
        this.fromComputer(message);
      } catch (error) {
        console.error(`From the computer (${message.type}):`, error);
      }
    });
    socket.on("close", () => {
      if (!me || this.computer !== me) return;
      this.computer = null;
      for (const run of this.runs.interrupted([...me.boards.keys()], "The computer went offline during the turn.")) this.runChanged(run.id, this.runs.items(run.id, run.rev));
      this.changed();
    });
  }

  /** The slash commands an agent offers on the computer, once it has said. */
  commands(agent: SessionAgent): AgentCommand[] {
    return this.computer?.commands.get(agent) ?? [];
  }

  /** Project files whose path holds every word of the query, the closest first. */
  files(boardId: string, query: string, limit = 30): string[] {
    const paths = this.computer?.files.get(boardId) ?? [];
    const words = query.toLowerCase().split(/[\s/]+/u).filter(Boolean);
    const found = paths.filter((path) => { const lower = path.toLowerCase(); return words.every((word) => lower.includes(word)); });
    // A name that starts with the query beats a folder that holds it; then the shorter path.
    const last = words.at(-1) ?? "";
    const score = (path: string) => { const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase(); return (name.startsWith(last) ? 0 : name.includes(last) ? 1 : 2) * 1000 + path.length; };
    return found.sort((a, b) => score(a) - score(b)).slice(0, limit);
  }

  private fromComputer(message: Exclude<FromComputer, { type: "hello" | "commands" | "files" }>) {
    switch (message.type) {
      case "session":
        this.runs.opened(message.run, message.sessionId, message.cwd, message.config);
        this.runChanged(message.run, []);
        this.changed();
        return;
      case "update": {
        const before = this.runs.run(message.run).state;
        this.runChanged(message.run, this.runs.update(message.run, message.update));
        if (this.runs.run(message.run).state !== before) this.changed();
        return;
      }
      case "permission": {
        const item = this.runs.ask(message.run, message.requestId, message.request);
        this.runChanged(message.run, [item]);
        this.changed();
        return;
      }
      case "turn":
        this.runChanged(message.run, this.runs.turnEnded(message.run, message.stopReason === "refusal" ? "The agent refused the request." : null));
        this.changed();
        return;
      case "failed":
        this.runChanged(message.run, this.runs.turnEnded(message.run, message.error));
        this.changed();
        return;
    }
  }
}

function refuse(socket: Duplex, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Changes when any connection, this process's or another's, commits a write. */
export function dataVersion(store: Store): string {
  const pragma = (store.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  const latest = (store.db.prepare("SELECT max(id) AS id FROM events").get() as { id: number | null }).id ?? 0;
  return `${pragma}:${latest}`;
}
