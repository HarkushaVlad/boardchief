// OpenCode v2 end to end: SQLite sessions (session_v2, session_message, session_part) upload
// incrementally, read as a chat with decisions linked, and the v2 server plugin injects orientation
// and owner answers.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { serve, type ServerType } from "@hono/node-server";
import { captureLine } from "../plugin/capture.ts";
import { openDb } from "../src/core/db.ts";
import { appendSessionBatch, readDecisionLinks, readSessionMessages, readSessionMeta } from "../src/core/sessions.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

let server: ServerType;
let port: number;
let store: Store;
const dir = mkdtempSync(join(tmpdir(), "boardchief-opencode-"));
const project = join(dir, "project");
const home = join(dir, "home");

before(async () => {
  store = new Store(openDb(join(dir, "board.db")));
  store.createBoard({ id: "iskra", title: "Iskra" });
  const app = createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media") });
  port = await new Promise((done) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  mkdirSync(join(project, ".boardchief"), { recursive: true });
  writeFileSync(join(project, ".boardchief", "project.json"), JSON.stringify({ board: "iskra" }));
});

after(() => server.close());

function initOpenCodeDb(dbPath: string) {
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      directory TEXT NOT NULL,
      title TEXT,
      version TEXT NOT NULL,
      time_busy INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      type TEXT NOT NULL,
      seq INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE TABLE session_part (
      message_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL
    );
  `);
  return db;
}

const sync = async (env: Record<string, string>) => JSON.parse((await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../plugin/sync.ts"), "--project", project], {
  env: { ...process.env, HOME: home, XDG_STATE_HOME: join(dir, "state"), BOARDCHIEF_URL: `http://127.0.0.1:${port}`, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", ...env },
  encoding: "utf8",
})).stdout) as { ok: boolean; uploaded: number; error?: string };

test("an OpenCode conversation reads as a chat, with its decision linked and secrets masked", async () => {
  const root = mkdtempSync(join(tmpdir(), "boardchief-oc-archive-"));
  const entries = [
    { type: "session_meta", version: "2.7.0", cwd: "/p" },
    { type: "user", time: { created: 1_760_000_000_000 }, text: "Paint the door sk-ant-abcdefghijklmnopqrstuvwxyz123456", files: [{ mime: "image/png", filename: "door.png" }] },
    {
      type: "assistant",
      time: { created: 1_760_000_001_000, completed: 1_760_000_002_000 },
      model: { providerID: "anthropic", id: "claude-sonnet-5-5", variant: "high" },
      tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 50, write: 10 } },
      content: [
        { type: "reasoning", text: "Check color first." },
        { type: "tool", id: "call_1", name: "read", state: { status: "completed", input: { filePath: "/p/door.txt" }, content: [{ type: "text", text: "white" }] } },
        { type: "tool", id: "call_2", name: "boardchief_boardchief_record_decision", state: { status: "completed", input: { cardId: "door", text: "Blue" }, content: [{ type: "text", text: "Recorded d-59a0e7 · boardchief:toy/door#d-59a0e7." }] } },
        { type: "text", text: "It is blue." },
      ],
    },
    { type: "shell", shellID: "sh_1", command: "npm test", status: "completed", exit: 0, output: "all green", time: { created: 1_760_000_003_000 } },
    { type: "compaction", status: "completed", reason: "auto", summary: "Door is blue.", time: { created: 1_760_000_004_000 } },
  ];
  const lines = entries.map((entry) => captureLine("opencode", JSON.stringify(entry))!).filter(Boolean);
  await appendSessionBatch(root, { agent: "opencode", sessionId: "ses_abc12345", offset: 0, nextOffset: 5, lines, capture: 2, cwd: "/p", name: "Blue door" });

  const messages = await readSessionMessages(root, "opencode", "ses_abc12345");
  assert.deepEqual(messages.map(({ role, text, tool }) => [role, tool?.name ?? text, tool?.result]), [
    ["user", "Paint the door [secret]\n[image]", undefined],
    ["thinking", "Check color first.", undefined],
    ["tool", "read", "white"],
    ["tool", "boardchief_boardchief_record_decision", "Recorded d-59a0e7 · boardchief:toy/door#d-59a0e7."],
    ["assistant", "It is blue.", undefined],
    ["tool", "bash", "all green"],
    ["note", "The conversation was compacted here.", undefined],
    ["note", "Door is blue.", undefined],
  ]);
  assert.equal((await readDecisionLinks(root))["d-59a0e7"]?.message, 3);
  const meta = (await readSessionMeta(root, "opencode", "ses_abc12345"))!;
  assert.deepEqual([meta.title, meta.agentVersion, meta.models, meta.efforts, meta.tokens], [
    "Blue door",
    "2.7.0",
    ["claude-sonnet-5-5"],
    ["high"],
    { input: 160, output: 25 },
  ]);
});

test("OpenCode SQLite sessions upload incrementally and wait for in-flight assistant messages", async () => {
  const card = store.createCard("iskra", { title: "OpenCode sync" }, "agent");
  const decision = store.recordDecision("iskra", card.id, { text: "Use seq cursor.", by: "agent" }, "agent");
  const dbPath = join(home, ".local", "share", "opencode", "opencode.db");
  const db = initOpenCodeDb(dbPath);
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)").run("ses_live1234", null, project, "Sync test", "2.7.0", 1_760_000_000_000);
  db.prepare("INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)").run("ses_child123", "ses_live1234", project, "Subagent", "2.7.0", null);
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)").run("msg_1", "ses_live1234", "user", 1, JSON.stringify({ time: { created: 1_760_000_000_000 }, text: "Start" }));
  // Still streaming (no time.completed while time_busy is set): must wait.
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)").run("msg_2", "ses_live1234", "assistant", 2, JSON.stringify({ time: { created: 1_760_000_001_000 }, model: { id: "deepseek-flash" }, content: [] }));
  db.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?)").run("msg_2", "ses_live1234", 0, "tool", JSON.stringify({
    type: "tool",
    id: "tc_1",
    name: "boardchief_boardchief_record_decision",
    state: { status: "running", input: { cardId: card.id } },
  }));
  db.close();

  const first = await sync({ OPENCODE_DB: dbPath });
  assert.deepEqual([first.ok, first.uploaded], [true, 1], first.error);
  const afterFirst = await (await fetch(`http://127.0.0.1:${port}/api/sessions/opencode/ses_live1234`)).json() as { messages: Array<{ role: string; text: string }> };
  assert.deepEqual(afterFirst.messages.map((m) => [m.role, m.text]), [["user", "Start"]]);

  // Step finishes: update part + assistant completion time + clear time_busy.
  const db2 = new DatabaseSync(dbPath);
  db2.prepare("UPDATE session_part SET data = ? WHERE message_id = ?").run(JSON.stringify({
    type: "tool",
    id: "tc_1",
    name: "boardchief_boardchief_record_decision",
    state: { status: "completed", input: { cardId: card.id }, content: [{ type: "text", text: `Recorded ${decision.id} · boardchief:iskra/${card.id}#${decision.id}.` }] },
  }), "msg_2");
  db2.prepare("INSERT INTO session_part VALUES (?, ?, ?, ?, ?)").run("msg_2", "ses_live1234", 1, "text", JSON.stringify({ type: "text", text: "Recorded it." }));
  db2.prepare("UPDATE session_message SET data = ? WHERE id = ?").run(JSON.stringify({ time: { created: 1_760_000_001_000, completed: 1_760_000_002_000 }, model: { id: "deepseek-flash" }, content: [] }), "msg_2");
  db2.prepare("UPDATE session_v2 SET time_busy = NULL WHERE id = ?").run("ses_live1234");
  db2.close();

  const second = await sync({ OPENCODE_DB: dbPath });
  assert.deepEqual([second.ok, second.uploaded], [true, 1], second.error);
  assert.equal((await sync({ OPENCODE_DB: dbPath })).uploaded, 0);

  const found = await (await fetch(`http://127.0.0.1:${port}/api/decisions/${decision.id}/conversation`)).json() as { link: { agent: string; sessionId: string; message: number } | null };
  assert.deepEqual(found.link && { agent: found.link.agent, sessionId: found.link.sessionId, message: found.link.message }, { agent: "opencode", sessionId: "ses_live1234", message: 1 });
});

test("OpenCode v2 server plugin injects orientation and owner answers, and skips child sessions", async () => {
  const prevUrl = process.env.BOARDCHIEF_URL;
  process.env.BOARDCHIEF_URL = `http://127.0.0.1:${port}`;
  try {
    const { default: plugin } = await import(`../plugin/server.ts?t=${Date.now()}`);
    assert.equal(plugin.id, "boardchief");

    const hooks = new Map<string, (event: any) => Promise<void> | void>();
    let disposed = 0;
    const cleanup = await plugin.setup({
      location: { directory: project },
      session: {
        get: async ({ sessionID }: { sessionID: string }) => ({ parentID: sessionID === "ses_sub" ? "ses_main" : null }),
        hook: async (name: string, cb: (event: any) => Promise<void> | void) => {
          hooks.set(name, cb);
          return { dispose: () => { disposed += 1; } };
        },
      },
      tool: {
        hook: async (name: string, cb: () => void) => {
          hooks.set(`tool:${name}`, cb);
          return { dispose: () => { disposed += 1; } };
        },
      },
    });

    await hooks.get("prompt")!({ sessionID: "ses_main" });
    const firstSystem: Array<{ type: string; text: string }> = [];
    await hooks.get("context")!({ sessionID: "ses_main", system: firstSystem });
    assert.equal(firstSystem.length, 1);
    assert.match(firstSystem[0]!.text, /board `iskra`[\s\S]*files\.ts" attach iskra/u);

    // Child session receives nothing.
    const childSystem: Array<{ type: string; text: string }> = [];
    await hooks.get("prompt")!({ sessionID: "ses_sub" });
    await hooks.get("context")!({ sessionID: "ses_sub", system: childSystem });
    assert.equal(childSystem.length, 0);

    // Owner answers a card -> next prompt picks it up for context.
    const card = store.createCard("iskra", { title: "OpenCode news" }, "agent");
    store.askOwner("iskra", card.id, { note: "Ready." }, "agent");
    store.respondToReview("iskra", card.id, { verdict: "send-back", comment: "Try again." });

    await hooks.get("prompt")!({ sessionID: "ses_main" });
    const secondSystem: Array<{ type: string; text: string }> = [];
    await hooks.get("context")!({ sessionID: "ses_main", system: secondSystem });
    assert.equal(secondSystem.length, 2);
    assert.match(secondSystem[1]!.text, /The owner answered[\s\S]*OpenCode news/u);

    await cleanup?.();
    assert.equal(disposed, 3);
  } finally {
    if (prevUrl === undefined) delete process.env.BOARDCHIEF_URL;
    else process.env.BOARDCHIEF_URL = prevUrl;
  }
});
