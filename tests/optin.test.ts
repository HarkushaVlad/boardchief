// BoardChief is opt-in: in a folder without a board the MCP server shows nothing, and connecting
// the folder (src/agent/connect.ts, what /boardchief runs) brings the tools without a restart.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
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
let env: Record<string, string>;
const dir = mkdtempSync(join(tmpdir(), "boardchief-optin-"));
const project = join(dir, "Weather Station");

before(async () => {
  const store = new Store(openDb(join(dir, "board.db")));
  const port: number = await new Promise((done) => { server = serve({ fetch: createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "sessions", "media") }).fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  mkdirSync(project);
  env = { ...process.env, HOME: dir, BOARDCHIEF_URL: `http://127.0.0.1:${port}`, BOARDCHIEF_NO_SYNC: "1" } as Record<string, string>;
  client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(import.meta.dirname, "../src/mcp/main.ts")], cwd: project, env }));
});

after(async () => {
  await client.close();
  server.close();
});

test("the tools appear only once the folder is connected", async () => {
  assert.deepEqual((await client.listTools()).tools, []);
  assert.equal(client.getInstructions(), undefined);

  const { stdout } = await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/agent/connect.ts")], { cwd: project, env });
  assert.match(stdout, /Created the board “Weather Station” \(weather-station\)/u);
  assert.deepEqual(JSON.parse(readFileSync(join(project, ".boardchief", "project.json"), "utf8")), { board: "weather-station" });

  const deadline = Date.now() + 6000;
  let names: string[] = [];
  while (Date.now() < deadline && !names.length) {
    await new Promise((done) => setTimeout(done, 300));
    names = (await client.listTools()).tools.map((tool) => tool.name);
  }
  assert.ok(names.includes("boardchief_get_board"), "tools appear after connecting");

  // Connecting again finds the same board.
  const again = await promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/agent/connect.ts")], { cwd: project, env });
  assert.match(again.stdout, /^Connected the board/u);
  assert.ok(existsSync(join(project, ".boardchief", "project.json")));
});
