// Conversations end to end: a Claude Code transcript on the agent's computer, uploaded by the sync,
// links the decision it recorded to the place in the conversation.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve, type ServerType } from "@hono/node-server";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

let server: ServerType;
let port: number;
let store: Store;
const dir = mkdtempSync(join(tmpdir(), "boardchief-sessions-"));
const project = join(dir, "project");
const home = join(dir, "home");

before(async () => {
  store = new Store(openDb(join(dir, "board.db")));
  store.createBoard({ id: "iskra", title: "Iskra" });
  port = await new Promise((done) => { server = serve({ fetch: createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "sessions", "media") }).fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  mkdirSync(join(project, ".boardchief"), { recursive: true });
  writeFileSync(join(project, ".boardchief", "project.json"), JSON.stringify({ board: "iskra" }));
});

after(() => server.close());

// Asynchronous: the board's server runs in this process and must keep answering.
const sync = async () => JSON.parse((await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../plugin/sync.ts"), "--project", project], {
  env: { ...process.env, HOME: home, XDG_STATE_HOME: join(dir, "state"), BOARDCHIEF_URL: `http://127.0.0.1:${port}`, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" },
  encoding: "utf8",
})).stdout) as { ok: boolean; uploaded: number; error?: string };

const api = async <T>(path: string) => (await fetch(`http://127.0.0.1:${port}/api${path}`)).json() as Promise<T>;

test("a decision opens the conversation where it was made", async () => {
  const card = store.createCard("iskra", { title: "Wake word on the laptop" }, "agent");
  const decision = store.recordDecision("iskra", card.id, { text: "Use the small model.", by: "owner" }, "agent");
  const transcripts = join(home, ".claude", "projects", project.replace(/[^A-Za-z0-9]/gu, "-"));
  mkdirSync(transcripts, { recursive: true });
  const file = join(transcripts, "11111111-2222-3333-4444-555555555555.jsonl");
  const line = (entry: object) => appendFileSync(file, `${JSON.stringify({ cwd: project, timestamp: "2026-12-19T10:00:00Z", sessionId: "11111111-2222-3333-4444-555555555555", ...entry })}\n`);
  line({ type: "user", message: { role: "user", content: "Which model? My key is sk-ant-abcdefghijklmnopqrstuvwxyz123456" } });
  line({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "The small one is fast enough." }, { type: "tool_use", id: "tool-1", name: "mcp__boardchief__boardchief_record_decision", input: { cardId: card.id, text: "Use the small model." } }] } });
  line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-1", content: `Recorded ${decision.id} · boardchief:iskra/${card.id}#${decision.id}.` }] } });

  const first = await sync();
  assert.deepEqual([first.ok, first.uploaded], [true, 1], first.error);
  const found = await api<{ link: { message: number; model: string } | null; excerpt: { text: string } | null }>(`/decisions/${decision.id}/conversation`);
  assert.equal(found.link?.model, "claude-opus-5-5");
  assert.match(found.excerpt!.text, /The small one is fast enough/u);
  assert.doesNotMatch(found.excerpt!.text, /abcdefghijklmnop/u, "secrets are masked before they leave the computer");
  const { conversations } = await api<{ conversations: Record<string, unknown> }>(`/boards/iskra/cards/${card.id}`);
  assert.ok(conversations[decision.id]);

  // Only what is new goes up next time.
  assert.equal((await sync()).uploaded, 0);
  line({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "Done." }] } });
  assert.equal((await sync()).uploaded, 1);
  const window = await api<{ messages: Array<{ text?: string }> }>("/sessions/claude-code/11111111-2222-3333-4444-555555555555");
  assert.equal(window.messages.at(-1)?.text, "Done.");
});

test("a session is linked to each card its boardchief calls named, the last call kept", async () => {
  const { sessionCards } = await import("../src/core/sessions.ts");
  const tool = (i: number, name: string, input: object) => ({ i, at: `2026-12-19T10:0${i}:00Z`, role: "tool" as const, text: "", tool: { name, input: JSON.stringify(input), result: null, callId: null } });
  const cards = sessionCards([
    tool(0, "mcp__boardchief__boardchief_get_card", { cardId: "fix-login" }),
    tool(1, "mcp__plugin_boardchief_boardchief__boardchief_update_card", { cardId: "boardchief:web/fix-login", statusNote: "x" }),
    tool(2, "Bash", { command: "echo cardId" }),
    tool(3, "mcp__boardchief__boardchief_move_card", { cardId: "other", board: "web", status: "todo" }),
  ]);
  assert.deepEqual(cards, {
    "fix-login": { board: "web", message: 1, at: "2026-12-19T10:01:00Z" },
    other: { board: "web", message: 3, at: "2026-12-19T10:03:00Z" },
  });

  const withCommits = sessionCards([
    tool(0, "mcp__boardchief__boardchief_get_card", { cardId: "c-123456", board: "web" }),
    { i: 1, at: "2026-12-19T10:01:00Z", role: "tool" as const, text: "", tool: { name: "Bash", input: JSON.stringify({ command: 'git commit -m "Fix\n\nBoardChief-Card: c-123456"' }), result: "[main abc1234] Fix", callId: null } },
    { i: 2, at: "2026-12-19T10:02:00Z", role: "tool" as const, text: "", tool: { name: "Bash", input: JSON.stringify({ command: 'git commit -m "Only trailer\n\nBoardChief-Card: c-999999"' }), result: "[main def5678] Only trailer", callId: null } },
  ]);
  assert.deepEqual(withCommits["c-123456"]?.commits, ["abc1234"]);
  assert.deepEqual(withCommits["c-999999"]?.commits, ["def5678"]);
});

test("a server with no conversation archive yet starts", async () => {
  const { rereadArchive, readCardLinks } = await import("../src/core/sessions.ts");
  const root = join(mkdtempSync(join(tmpdir(), "boardchief-links-")), "sessions");
  await rereadArchive(root);
  assert.deepEqual(await readCardLinks(root), {});
});
