// Open pages hear about every change over /api/socket, and a socket without Access is refused.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import type { Server } from "node:http";
import { WebSocket } from "ws";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";
import { AccessDenied } from "../src/server/access.ts";

async function start(verifyAccess?: (token: string | undefined) => Promise<unknown>) {
  const store = new Store(openDb(join(mkdtempSync(join(tmpdir(), "boardchief-socket-")), "board.db")));
  let server!: Server;
  const { runs, hub } = live(store);
  const port: number = await new Promise((done) => { server = serve({ fetch: createApp(store, { runs, hub, sessionsRoot: join(tmpdir(), "x"), mediaRoot: join(tmpdir(), "x") }).fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)) as Server; });
  hub.attach(server, verifyAccess);
  return { store, server, url: `ws://127.0.0.1:${port}/api/socket` };
}

test("a change reaches an open socket", async () => {
  const { store, server, url } = await start();
  const ws = new WebSocket(url);
  await new Promise((done) => ws.once("open", done));
  const heard = new Promise((done) => ws.once("message", (data) => done(String(data))));
  store.createBoard({ id: "demo", title: "Demo" });
  assert.equal(await heard, "changed");
  ws.close();
  server.close();
});

test("a socket without Access is refused", async () => {
  const { server, url } = await start(async (token) => { if (token !== "good") throw new AccessDenied("no"); });
  const status = await new Promise((done) => new WebSocket(url).once("unexpected-response", (_request, response) => done(response.statusCode)));
  assert.equal(status, 403);
  const ok = new WebSocket(url, { headers: { "cf-access-jwt-assertion": "good" } });
  await new Promise((done) => ok.once("open", done));
  ok.close();
  server.close();
});
