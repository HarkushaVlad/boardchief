// The board's own MCP endpoint, as the claude.ai connector uses it: over HTTP, with no folder and no files.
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
  await client.connect(new StreamableHTTPClientTransport(new URL(base), { requestInit: { headers: signedIn } }) as never);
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

test("the tools are the computer's, without what needs its files", async () => {
  assert.match(client.getInstructions()!, /\.boardchief\/project\.json/u);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 13);
  const schemas = JSON.stringify(tools);
  assert.doesNotMatch(schemas, /this computer|"cwd"|"media"/u);
});

test("a card goes from start to review, and links lead to the public address", async () => {
  const noBoard = await run("boardchief_get_board", {});
  assert.equal(noBoard.isError, true);
  assert.match(noBoard.text, /boardchief_list_boards/u);

  const created = await run("boardchief_create_card", { board: "iskra", title: "Wake word", status: "in-progress" });
  assert.match(created.text, /https:\/\/127\.0\.0\.1:\d+\/b\/iskra\/c\/wake-word/u);
  await run("boardchief_record_decision", { cardId: "boardchief:iskra/wake-word", text: "One model for both.", by: "owner" });
  const refused = await run("boardchief_move_card", { board: "iskra", cardId: "wake-word", status: "done" });
  assert.equal(refused.isError, true);
  await run("boardchief_ask_owner", { board: "iskra", cardId: "wake-word", note: "Works.", checks: ["Say her name"] });
  const card = store.card("iskra", "wake-word");
  assert.equal(card.status, "review");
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
  assert.match(listed.text, /a\.pdf → a application\/pdf file, which cannot be read/u);
  const image = listed.content.find((block) => block.type === "image")!;
  assert.equal((await sharp(Buffer.from(image.data!, "base64")).metadata()).width, 1568);
  assert.ok(listed.content.some((block) => block.text?.endsWith("Привіт")));

  // Its files move with a renamed board; the old id, still in some project.json, finds them.
  store.renameBoard("iskra", "spark", () => renameSync(join(dir, "media", "iskra"), join(dir, "media", "spark")));
  const again = await run("boardchief_unsorted", { board: "iskra" });
  assert.equal(again.isError, false, again.text);
  assert.ok(again.content.some((block) => block.type === "image"));
});
