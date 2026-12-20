// The MCP server end to end: a real board server, the MCP server as an agent starts it, its tools.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

let server: ServerType;
let client: Client;
const dir = mkdtempSync(join(tmpdir(), "boardchief-mcp-"));
const project = join(dir, "project");

before(async () => {
  const store = new Store(openDb(join(dir, "board.db")));
  store.createBoard({ id: "iskra", title: "Iskra" });
  const port: number = await new Promise((done) => { server = serve({ fetch: createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "sessions", "media") }).fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  mkdirSync(join(project, ".boardchief"), { recursive: true });
  writeFileSync(join(project, ".boardchief", "project.json"), JSON.stringify({ board: "iskra" }));
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../src/mcp/main.ts")], cwd: project, env: { ...process.env, HOME: dir, BOARDCHIEF_URL: `http://127.0.0.1:${port}` } as Record<string, string> }));
});

after(async () => {
  await client.close();
  server.close();
});

const text = (result: unknown) => ((result as { content: Array<{ text: string }> }).content[0]!.text);
const run = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args });
  return { text: text(result), isError: Boolean((result as { isError?: boolean }).isError) };
};

test("an agent works a card from start to review through the tools", async () => {
  const { tools } = await client.listTools();
  assert.ok(tools.some((entry) => entry.name === "boardchief_ask_owner"));

  const created = await run("boardchief_create_card", { title: "Wake word on the laptop", status: "todo", goal: "She hears her name on the laptop too.", doneWhen: ["Wakes in 9 of 10 tries"], tags: ["agent"] });
  assert.match(created.text, /boardchief:iskra\/wake-word-on-the-laptop/u);
  assert.match((await run("boardchief_move_card", { cardId: "wake-word-on-the-laptop", status: "in-progress" })).text, /In Progress/u);
  assert.match((await run("boardchief_record_decision", { cardId: "wake-word-on-the-laptop", text: "Use the same model as on the PC.", by: "owner", commits: ["abc1234"] })).text, /Recorded d-/u);

  const refused = await run("boardchief_move_card", { cardId: "wake-word-on-the-laptop", status: "done" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Only the owner/u);

  const asked = await run("boardchief_ask_owner", { cardId: "wake-word-on-the-laptop", note: "Works with the built-in mic.", checks: ["Say her name 10 times"], questions: [{ prompt: "Lower the threshold?", kind: "yes-no" }] });
  assert.match(asked.text, /Swipeview/u);

  const card = (await run("boardchief_get_card", { cardId: "wake-word-on-the-laptop" })).text;
  assert.match(card, /Review \(waiting on the owner\)/u);
  assert.match(card, /step c1: Say her name 10 times → \(not checked\)/u);
  assert.match(card, /commits: abc1234/u);

  const board = (await run("boardchief_get_board", { query: "laptop" })).text;
  assert.match(board, /wake-word-on-the-laptop · Wake word on the laptop \[waiting on the owner; agent\]/u);
  assert.match((await run("boardchief_history", { limit: 3 })).text, /agent: Asked the owner/u);
});

test("an agent reads Unsorted and sorts it into cards", async () => {
  assert.match((await run("boardchief_unsorted", {})).text, /empty/u);
  const port = (server.address() as { port: number }).port;
  const added = await fetch(`http://127.0.0.1:${port}/api/boards/iskra/unsorted`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Темна тема\nЕкспорт у markdown" }) });
  const { note } = await added.json() as { note: { id: string } };
  const listed = (await run("boardchief_unsorted", {})).text;
  assert.match(listed, new RegExp(`${note.id}[\\s\\S]*Темна тема`, "u"));
  await run("boardchief_create_card", { title: "Темна тема" });
  assert.match((await run("boardchief_mark_sorted", { notes: [note.id], cards: ["темна-тема"] })).text, /Sorted 1 note into 1 card/u);
  assert.match((await run("boardchief_unsorted", {})).text, /empty/u);
});

test("a project without a board says how to add one", async () => {
  const result = await run("boardchief_get_board", { cwd: dir });
  assert.equal(result.isError, true);
  assert.match(result.text, /project\.json/u);
});
