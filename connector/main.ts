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
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Readable, Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { WebSocket } from "ws";
import { accessHeaders, BASE, enc, readProjects } from "../src/agent/connection.ts";
import type { SessionAgent } from "../src/core/conversation.ts";
import { configOptions, type AgentCommand, type FromComputer, type ToComputer } from "../src/core/run.ts";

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
  /** Resolves to whether the agent takes pictures in a prompt. */
  ready: Promise<{ images: boolean }>;
}

interface Session {
  run: string;
  agent: SessionAgent;
  sessionId: string;
  queue: acp.ContentBlock[][];
  busy: boolean;
}

// ---------- what the message field offers ----------

/** The slash commands each agent last offered, kept so a new conversation offers them too. */
const COMMANDS = join(homedir(), ".config", "boardchief", "commands.json");
const commands: Partial<Record<SessionAgent, AgentCommand[]>> = (() => {
  try {
    return JSON.parse(readFileSync(COMMANDS, "utf8")) as Partial<Record<SessionAgent, AgentCommand[]>>;
  } catch {
    return {};
  }
})();

function offerCommands(agent: SessionAgent, list: AgentCommand[]) {
  commands[agent] = list;
  mkdirSync(join(homedir(), ".config", "boardchief"), { recursive: true });
  writeFileSync(COMMANDS, `${JSON.stringify(commands, null, 2)}\n`);
  toBoard({ type: "commands", agent, commands: list });
}

/**
 * An agent that has not offered its commands yet (a new computer) is asked: a session opened in a
 * project, with nothing said, makes it list them. The adapter is closed again unless a
 * conversation took it up meanwhile.
 */
async function askCommands(kind: SessionAgent, cwd: string) {
  const agent = agentFor(kind);
  try {
    await agent.ready;
    await agent.connection.agent.request("session/new", { cwd, mcpServers: [] });
    for (let waited = 0; !commands[kind] && waited < 20; waited += 1) await new Promise((resolve) => setTimeout(resolve, 500));
    if (!commands[kind]) log(`${kind} did not list its commands`);
  } catch (error) {
    log(`Could not ask ${kind} for its commands:`, problem(error));
  }
  if (![...sessions.values()].some((session) => session.agent === kind)) agent.process.kill();
}

/** Each board's project files (git's view: tracked, and new ones it does not ignore), sent when they change. */
const sentFiles = new Map<string, string>();
async function offerFiles() {
  for (const [boardId, dir] of Object.entries(readProjects())) {
    let paths: string[];
    try {
      const { stdout } = await promisify(execFile)("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: dir, maxBuffer: 64 * 1024 * 1024 });
      paths = [...new Set(stdout.split("\0").filter(Boolean))].slice(0, 50_000);
    } catch (error) {
      log(`No file list for ${boardId} (${dir}): ${problem(error)}`);
      continue;
    }
    const digest = createHash("sha1").update(paths.join("\n")).digest("hex");
    if (sentFiles.get(boardId) === digest) continue;
    sentFiles.set(boardId, digest);
    toBoard({ type: "files", board: boardId, paths });
  }
}

/**
 * The owner's message as the agent's prompt: the words, a link to each project file named with @,
 * the pictures (as pictures where the agent takes them), and the files saved where it can read them.
 */
async function promptOf(message: Extract<ToComputer, { type: "prompt" }>, images: boolean): Promise<acp.ContentBlock[]> {
  const blocks: acp.ContentBlock[] = [];
  const saved: string[] = [];
  const folder = join(tmpdir(), "boardchief", message.run);
  const save = (name: string, bytes: Uint8Array) => {
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `${Date.now().toString(36)}-${basename(name)}`);
    writeFileSync(path, bytes);
    saved.push(path);
    return path;
  };
  for (const path of message.mentions) blocks.push({ type: "resource_link", uri: pathToFileURL(join(message.cwd, path)).href, name: path });
  for (const media of message.pictures) {
    const response = await fetch(`${BASE}/api/boards/${enc(message.board)}/media/${enc(media.id)}`, { headers: accessHeaders() });
    if (!response.ok) throw new Error(`The picture ${media.name} did not come from the board (${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (images) blocks.push({ type: "image", mimeType: media.type, data: Buffer.from(bytes).toString("base64") });
    else {
      const path = save(media.name, bytes);
      blocks.push({ type: "resource_link", uri: pathToFileURL(path).href, name: media.name, mimeType: media.type });
    }
  }
  for (const file of message.files) {
    const path = save(file.name, Buffer.from(file.data, "base64"));
    blocks.push({ type: "resource_link", uri: pathToFileURL(path).href, name: file.name, mimeType: file.type });
  }
  // The paths in words too: every agent reads text, not every one reads a link.
  const text = saved.length ? `${message.text}\n\n(Attached, saved on this computer: ${saved.join(", ")})` : message.text;
  return [{ type: "text", text }, ...blocks];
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
      const update = ctx.params.update;
      // The slash commands go to the message field, not into the conversation.
      if (update.sessionUpdate === "available_commands_update") {
        offerCommands(kind, update.availableCommands.map((command) => ({ name: command.name, description: command.description, hint: command.input && "hint" in command.input ? command.input.hint : null })));
        return;
      }
      const session = bySessionId.get(ctx.params.sessionId);
      if (!session) return;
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
  const ready = connection.agent.request("initialize", { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "boardchief", version: "0.1.0" } })
    .then((response) => ({ images: response.agentCapabilities?.promptCapabilities?.image === true }));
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
      const prompt = session.queue.shift()!;
      const agent = agentFor(session.agent);
      const response = await agent.connection.agent.request("session/prompt", { sessionId: session.sessionId, prompt });
      toBoard({ type: "turn", run: session.run, stopReason: response.stopReason });
    }
  } catch (error) {
    session.queue.length = 0;
    toBoard({ type: "failed", run: session.run, error: problem(error, session.agent) });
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
        const { images } = await agentFor(message.agent).ready;
        session.queue.push(await promptOf(message, images));
        void work(session);
      } catch (error) {
        toBoard({ type: "failed", run: message.run, error: problem(error, message.agent) });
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

/** What went wrong, in words the owner can act on; `kind` names the agent it happened in. */
function problem(error: unknown, kind?: SessionAgent): string {
  // -32000: the agent is not signed in on this computer.
  if (kind && error instanceof acp.RequestError && error.code === -32000) {
    return kind === "codex"
      ? "Codex is not signed in on this computer: run “codex login” there, then send again."
      : "Claude Code is not signed in on this computer: run “claude” there and log in with /login, then send again.";
  }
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
    for (const [agent, list] of Object.entries(commands)) toBoard({ type: "commands", agent: agent as SessionAgent, commands: list });
    const first = boards[0]?.dir;
    if (first) for (const kind of Object.keys(BIN) as SessionAgent[]) if (!commands[kind]) void askCommands(kind, first);
    sentFiles.clear();
    void offerFiles();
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
setInterval(() => { if (board?.readyState === WebSocket.OPEN) void offerFiles(); }, 60_000).unref();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    for (const agent of agents.values()) agent.process.kill();
    process.exit(0);
  });
}
