// The service on the owner's computer that runs the board's conversations. It keeps one outgoing
// WebSocket to the board (/api/computer, through Cloudflare Access with the agent token from
// ~/.config/boardchief/agent.env, or straight to a board on this machine), and does only this: run
// Claude Code or Codex in a board's project folder, with the owner's messages, and stream what the
// agent does back. Nothing else reaches the computer: no shell, no other folder.
//
// The agents speak the Agent Client Protocol (ACP) through their adapters, claude-agent-acp and
// codex-acp, so both stream text, thinking, tool calls with their output, plans and permission
// requests in one shape. Each agent works with the owner's own settings: the same permissions, model
// and MCP servers as in the terminal. A session is the agent's own, kept in its transcript, so a later
// message resumes it even after this service restarted.
//
//   node connector/main.ts                 (connector/install.ts runs it as a systemd user service)
// The folder of each board's project comes from ~/.config/boardchief/projects.json, which
// src/agent/connect.ts fills.
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { WebSocket } from "ws";
import { accessHeaders, BASE, readProjects } from "../src/agent/connection.ts";
import type { SessionAgent } from "../src/core/conversation.ts";
import { configOptions, type FromComputer, type ToComputer } from "../src/core/run.ts";

const BIN: Record<SessionAgent, string> = {
  "claude-code": join(import.meta.dirname, "node_modules/.bin/claude-agent-acp"),
  codex: join(import.meta.dirname, "node_modules/.bin/codex-acp"),
};
for (const [agent, bin] of Object.entries(BIN)) if (!existsSync(bin)) throw new Error(`No adapter for ${agent} at ${bin}: run npm ci in ${import.meta.dirname}.`);

const log = (...parts: unknown[]) => console.log(new Date().toISOString(), ...parts);

// ---------- the agents ----------

/** One adapter process per agent; it holds every session of that agent. */
interface Agent {
  process: ChildProcess;
  connection: acp.ClientConnection;
  ready: Promise<void>;
}

interface Session {
  run: string;
  agent: SessionAgent;
  sessionId: string;
  queue: string[];
  busy: boolean;
}

const agents = new Map<SessionAgent, Agent>();
const sessions = new Map<string, Session>(); // by run
const bySessionId = new Map<string, Session>();
const permissions = new Map<string, { run: string; resolve: (optionId: string | null) => void }>();

function agentFor(kind: SessionAgent): Agent {
  const known = agents.get(kind);
  if (known) return known;
  const child = spawn(BIN[kind], [], { stdio: ["pipe", "pipe", "pipe"] });
  child.stderr!.on("data", (chunk: Buffer) => { for (const line of String(chunk).split("\n")) if (line.trim()) log(`[${kind}]`, line); });
  const app = acp.client({ name: "boardchief" })
    .onNotification("session/update", (ctx) => {
      const session = bySessionId.get(ctx.params.sessionId);
      // The list of slash commands is long and says nothing about the work.
      if (!session || ctx.params.update.sessionUpdate === "available_commands_update") return;
      toBoard({ type: "update", run: session.run, update: ctx.params.update as never });
    })
    .onRequest("session/request_permission", (ctx) => {
      const session = bySessionId.get(ctx.params.sessionId);
      if (!session) return { outcome: { outcome: "cancelled" } };
      const requestId = randomBytes(4).toString("hex");
      toBoard({ type: "permission", run: session.run, requestId, request: { toolCall: ctx.params.toolCall as never, options: ctx.params.options } });
      return new Promise((resolve) => {
        permissions.set(requestId, {
          run: session.run,
          resolve: (optionId) => resolve({ outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } }),
        });
      });
    });
  const connection = app.connect(acp.ndJsonStream(Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>));
  const ready = connection.agent.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "boardchief", version: "0.1.0" } }).then(() => undefined);
  const agent: Agent = { process: child, connection, ready };
  agents.set(kind, agent);
  child.on("exit", (code, signal) => {
    log(`${kind} adapter exited (${signal ?? code})`);
    agents.delete(kind);
    for (const session of [...sessions.values()].filter((entry) => entry.agent === kind)) {
      forget(session);
      if (session.busy) toBoard({ type: "failed", run: session.run, error: `${kind === "codex" ? "Codex" : "Claude Code"} stopped (${signal ?? `exit ${code}`}).` });
    }
  });
  return agent;
}

function forget(session: Session) {
  sessions.delete(session.run);
  bySessionId.delete(session.sessionId);
}

/** The run's session: open already, resumed from the agent's transcript, or new. */
async function sessionFor(message: Extract<ToComputer, { type: "prompt" }>): Promise<Session> {
  const open = sessions.get(message.run);
  if (open) return open;
  const agent = agentFor(message.agent);
  await agent.ready;
  const response = message.sessionId
    ? { sessionId: message.sessionId, ...await agent.connection.agent.request("session/resume", { sessionId: message.sessionId, cwd: message.cwd, mcpServers: [] }) }
    : await agent.connection.agent.request("session/new", { cwd: message.cwd, mcpServers: [] });
  const session: Session = { run: message.run, agent: message.agent, sessionId: response.sessionId, queue: [], busy: false };
  sessions.set(message.run, session);
  bySessionId.set(session.sessionId, session);
  toBoard({ type: "session", run: message.run, sessionId: session.sessionId, cwd: message.cwd, config: configOptions((response as { configOptions?: unknown[] }).configOptions ?? []) });
  return session;
}

/** Takes the owner's messages one turn at a time. */
async function work(session: Session) {
  if (session.busy) return;
  session.busy = true;
  try {
    while (session.queue.length) {
      const text = session.queue.shift()!;
      const agent = agentFor(session.agent);
      const response = await agent.connection.agent.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text }] });
      toBoard({ type: "turn", run: session.run, stopReason: response.stopReason });
    }
  } catch (error) {
    session.queue.length = 0;
    toBoard({ type: "failed", run: session.run, error: problem(error) });
  } finally {
    session.busy = false;
  }
}

async function handle(message: ToComputer) {
  switch (message.type) {
    case "prompt": {
      if (readProjects()[message.board] !== message.cwd) {
        toBoard({ type: "failed", run: message.run, error: `This computer does not run agents in ${message.cwd}.` });
        return;
      }
      try {
        const session = await sessionFor(message);
        session.queue.push(message.text);
        void work(session);
      } catch (error) {
        toBoard({ type: "failed", run: message.run, error: problem(error) });
      }
      return;
    }
    case "cancel": {
      const session = sessions.get(message.run);
      for (const [id, pending] of permissions) if (pending.run === message.run) { pending.resolve(null); permissions.delete(id); }
      if (session) {
        session.queue.length = 0;
        await agentFor(session.agent).connection.agent.notify("session/cancel", { sessionId: session.sessionId });
      }
      return;
    }
    case "permission": {
      permissions.get(message.requestId)?.resolve(message.optionId);
      permissions.delete(message.requestId);
      return;
    }
    case "config": {
      const session = sessions.get(message.run);
      if (session) await agentFor(session.agent).connection.agent.request("session/set_config_option", { sessionId: session.sessionId, configId: message.configId, value: message.value });
      return;
    }
  }
}

function problem(error: unknown): string {
  if (error instanceof acp.RequestError) return error.message;
  if (error && typeof error === "object" && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

// ---------- the board ----------

let board: WebSocket | null = null;

function toBoard(message: FromComputer) {
  if (board?.readyState === WebSocket.OPEN) board.send(JSON.stringify(message));
}

function connect(retry = 0) {
  const url = new URL("/api/computer", BASE);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(url, { headers: accessHeaders() });
  board = socket;
  socket.on("open", () => {
    retry = 0;
    const boards = Object.entries(readProjects()).map(([id, dir]) => ({ board: id, dir }));
    log(`Connected to ${BASE}: ${boards.map((entry) => entry.board).join(", ") || "no projects"}`);
    toBoard({ type: "hello", computer: hostname(), boards, agents: Object.keys(BIN) as SessionAgent[] });
  });
  socket.on("message", (data) => {
    let message: ToComputer;
    try {
      message = JSON.parse(String(data)) as ToComputer;
    } catch {
      return;
    }
    handle(message).catch((error: unknown) => log("Could not handle", message.type, error));
  });
  socket.on("unexpected-response", (_request, response) => log(`The board refused the connection: ${response.statusCode}${response.statusCode === 403 ? " (check the Access token in agent.env)" : ""}`));
  socket.on("error", (error) => log("Connection problem:", error.message));
  socket.on("close", () => {
    if (board !== socket) return;
    board = null;
    // The board stopped the turns it was showing: stop them here too, so nothing runs unseen.
    for (const session of sessions.values()) if (session.busy) void handle({ type: "cancel", run: session.run });
    const wait = Math.min(30_000, 1_000 * 2 ** retry);
    setTimeout(() => connect(retry + 1), wait);
  });
}

log(`BoardChief connector for ${BASE}`);
connect();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const agent of agents.values()) agent.process.kill();
    process.exit(0);
  });
}
