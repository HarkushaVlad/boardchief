// The board's MCP endpoint as agents use it: at the board's own address, here behind a login.
import assert from "node:assert/strict";
import { mkdtempSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve, type ServerType } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import sharp from "sharp";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { AccessDenied } from "../src/server/access.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

const dir = mkdtempSync(join(tmpdir(), "boardchief-connector-"));
const store = new Store(openDb(join(dir, "board.db")));
const signedIn = { "cf-access-jwt-assertion": "good" };
let server: ServerType;
let base: string;
let client: Client;

before(async () => {
  store.createBoard({ id: "iskra", title: "Iskra" });
  const verifyAccess = async (token: string | undefined) => { if (token !== "good") throw new AccessDenied("Sign in."); };
  const app = createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media"), verifyAccess });
  const port: number = await new Promise((done) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  base = `http://127.0.0.1:${port}`;
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: { ...signedIn, "x-forwarded-proto": "https", "user-agent": "claude-code/2.0" } } }) as never);
});

after(async () => {
  await client.close();
  server.close();
});

type Block = { type: string; text?: string; data?: string; mimeType?: string };
const run = async (name: string, args: Record<string, unknown>) => {
  const result = await client.callTool({ name, arguments: args }) as { content: Block[]; isError?: boolean };
  return { text: result.content[0]!.text!, content: result.content, isError: Boolean(result.isError) };
};

test("without Access's token an agent is refused", async () => {
  const response = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(response.status, 403);
});

test("the address answers agents only when they ask as agents", async () => {
  const stream = await fetch(base, { headers: { ...signedIn, accept: "text/event-stream" } });
  assert.equal(stream.status, 405);
  // No page is built in this test: a browser's request goes on past the endpoint and finds none.
  assert.equal((await fetch(base, { headers: { ...signedIn, accept: "text/html" } })).status, 404);
});

test("an agent sets a project up and learns what to write down", async () => {
  assert.match(client.getInstructions()!, /\.boardchief\/project\.json/u);
  assert.match((await run("boardchief_create_board", { title: "Weather Station" })).text, /\{"board": "weather-station"\}/u);
  assert.match((await run("boardchief_list_boards", {})).text, /weather-station · Weather Station/u);
});

test("another site cannot change the board through the owner's browser", async () => {
  const send = (origin: string) => fetch(`${base}/api/boards`, { method: "POST", headers: { ...signedIn, origin, "content-type": "text/plain" }, body: JSON.stringify({ title: "Planted" }) });
  assert.equal((await send("https://evil.example")).status, 403);
  assert.equal((await send("null")).status, 403);
  assert.equal((await send(base)).status, 201);
});

test("a local board answers to local names only", async () => {
  const app = createApp(store, { ...live(store), local: true, sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media") });
  assert.equal((await app.request("http://rebound.example:4317/api/boards")).status, 403);
  assert.equal((await app.request("http://127.0.0.1:4317/api/boards")).status, 200);
});

test("the owner's notes are read and sorted into cards", async () => {
  const note = store.addUnsorted("iskra", { text: "Темна тема" });
  assert.match((await run("boardchief_unsorted", { board: "iskra" })).text, new RegExp(`${note.id}[\\s\\S]*Темна тема`, "u"));
  const made = /iskra\/(c-[0-9a-f]{6})/u.exec((await run("boardchief_create_card", { board: "iskra", title: "Темна тема" })).text)![1]!;
  assert.match((await run("boardchief_mark_sorted", { board: "iskra", notes: [note.id], cards: [made] })).text, /Sorted 1 note into 1 card/u);
  assert.match((await run("boardchief_unsorted", { board: "iskra" })).text, /empty/u);
});

test("a card goes from start to review, and links lead to the public address", async () => {
  const noBoard = await run("boardchief_get_board", {});
  assert.equal(noBoard.isError, true);
  assert.match(noBoard.text, /boardchief_list_boards/u);

  const created = await run("boardchief_create_card", { board: "iskra", title: "Wake word", status: "in-progress" });
  const id = /https:\/\/127\.0\.0\.1:\d+\/b\/iskra\/c\/(c-[0-9a-f]{6})/u.exec(created.text)![1]!;
  await run("boardchief_move_card", { board: "iskra", cardId: id, status: "in-progress", branch: "feat/wake-word" });
  assert.match((await run("boardchief_get_card", { board: "iskra", cardId: id })).text, /branch: feat\/wake-word/u);
  assert.match((await run("boardchief_get_board", { board: "iskra", query: "feat/wake-word" })).text, /Wake word \[branch: feat\/wake-word\]/u);
  await run("boardchief_record_decision", { cardId: `boardchief:iskra/${id}`, text: "One model for both.", by: "owner" });
  const refused = await run("boardchief_move_card", { board: "iskra", cardId: id, status: "done" });
  assert.equal(refused.isError, true);
  await run("boardchief_ask_owner", { board: "iskra", cardId: id, note: "Works.", checks: ["Say her name"], commits: ["1a2b3c4"] });
  const card = store.card("iskra", id);
  assert.equal(card.status, "review");
  assert.equal(card.review?.thread.at(-1)?.agent, "claude-code");
  assert.deepEqual(card.commits, ["1a2b3c4"]);
  assert.match((await run("boardchief_get_card", { board: "iskra", cardId: id })).text, /commits: 1a2b3c4/u);
  assert.equal(card.decisions.length, 1);
  assert.match((await run("boardchief_history", { board: "iskra", limit: 1 })).text, /agent:/u);
});

test("the owner's pictures and text come with the answer, after a rename too", async () => {
  const send = async (name: string, type: string, body: Uint8Array) => {
    const response = await fetch(`${base}/api/boards/iskra/media`, { method: "POST", headers: { ...signedIn, "content-type": type, "x-file-name": name }, body: body as never });
    return (await response.json() as { media: { id: string } }).media.id;
  };
  const picture = await send("a.png", "image/png", await sharp({ create: { width: 3000, height: 1000, channels: 3, background: "red" } }).png().toBuffer());
  const note = await send("a.md", "text/markdown", new TextEncoder().encode("Привіт"));
  const pdf = await send("a.pdf", "application/pdf", new TextEncoder().encode("%PDF-1.4"));
  await fetch(`${base}/api/boards/iskra/unsorted`, { method: "POST", headers: { ...signedIn, "content-type": "application/json" }, body: JSON.stringify({ text: "Look", media: [picture, note, pdf] }) });

  const listed = await run("boardchief_unsorted", { board: "iskra" });
  assert.match(listed.text, /a\.pdf → a application\/pdf file, which does not come/u);
  const image = listed.content.find((block) => block.type === "image")!;
  assert.equal((await sharp(Buffer.from(image.data!, "base64")).metadata()).width, 1568);
  assert.ok(listed.content.some((block) => block.text?.endsWith("Привіт")));

  // Its files move with a renamed board; the old id, still in some project.json, finds them.
  store.renameBoard("iskra", "spark", () => renameSync(join(dir, "media", "iskra"), join(dir, "media", "spark")));
  const again = await run("boardchief_unsorted", { board: "iskra" });
  assert.equal(again.isError, false, again.text);
  assert.ok(again.content.some((block) => block.type === "image"));
});

test("OpenCode is recognized as an agent, and its discovery probe is answered cleanly", async () => {
  const card = store.createCard("spark", { title: "Agent headers" }, "agent");
  const postMcp = (body: object, userAgent: string) => fetch(base, {
    method: "POST",
    headers: { ...signedIn, "content-type": "application/json", accept: "application/json, text/event-stream", "user-agent": userAgent },
    body: JSON.stringify(body),
  });

  // OpenCode v2 probes server/discover before falling back to initialize.
  const discover = await postMcp({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }, "opencode/2.7.0");
  assert.notEqual(discover.status, 500);

  // OpenCode sends _meta["ai.opencode/sessionID"] even when using a generic HTTP user-agent.
  const ocRes = await postMcp({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "boardchief_record_decision", arguments: { board: "spark", cardId: card.id, text: "From OpenCode." }, _meta: { "ai.opencode/sessionID": "ses_123456" } },
  }, "Bun/1.3");
  assert.equal(ocRes.status, 200);

  const updated = store.card("spark", card.id);
  assert.deepEqual(updated.decisions.map((d) => [d.text, d.agent]), [["From OpenCode.", "opencode"]]);
});
