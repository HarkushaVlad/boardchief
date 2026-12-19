// Conversations started from the board: the agent's ACP updates fold into items, and the board
// carries the owner's messages to the computer and the agent's stream back to the pages.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { openDb } from "../src/core/db.ts";
import type { FromComputer, RunItem, ToComputer } from "../src/core/run.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

function fresh() {
  const store = new Store(openDb(join(mkdtempSync(join(tmpdir(), "boardchief-runs-")), "board.db")));
  store.createBoard({ id: "demo", title: "Demo" });
  store.createCard("demo", { title: "Fix the thing" });
  return { store, ...live(store) };
}

test("text chunks of one message join; tool calls update in place; the plan is one item", () => {
  const { runs } = fresh();
  const run = runs.start("demo", "fix-the-thing", "claude-code", "Fix it");
  runs.update(run.id, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "Look" } });
  runs.update(run.id, { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "ing." } });
  runs.update(run.id, { sessionUpdate: "tool_call", toolCallId: "t1", title: "Terminal", kind: "execute", status: "pending", rawInput: {} });
  runs.update(run.id, { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "npm test", rawInput: { command: "npm test" } });
  runs.update(run.id, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "```console\nok\n```" } }] });
  runs.update(run.id, { sessionUpdate: "plan", entries: [{ content: "Read", status: "completed", priority: "high" }, { content: "Fix", status: "in_progress", priority: "high" }] });
  runs.update(run.id, { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "Done." } });
  const items = runs.items(run.id);
  assert.deepEqual(items.map((item) => item.kind), ["user", "assistant", "tool", "plan", "assistant"]);
  assert.equal(items[1]!.text, "Looking.");
  assert.deepEqual(items[2]!.tool, { title: "npm test", toolKind: "execute", status: "completed", input: "npm test", output: "ok", paths: [] });
  assert.equal(items[3]!.plan!.length, 2);
  assert.equal(runs.run(run.id).state, "working");
  // A page that saw rev N gets only what changed after it.
  const before = runs.run(run.id).rev;
  runs.update(run.id, { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: " Bye." } });
  assert.deepEqual(runs.items(run.id, before).map((item) => item.text), ["Done. Bye."]);
});

test("a permission request waits on the owner; the end of a turn voids an open one", () => {
  const { runs } = fresh();
  const run = runs.start("demo", "fix-the-thing", "codex", "Fix it");
  runs.ask(run.id, "p1", { toolCall: { title: "Write a.txt", kind: "edit", rawInput: { path: "/x/a.txt" } }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }, { optionId: "no", name: "No", kind: "reject_once" }] });
  assert.equal(runs.run(run.id).state, "waiting");
  assert.throws(() => runs.answer(run.id, "p1", "maybe"), /options/u);
  runs.answer(run.id, "p1", "yes");
  assert.equal(runs.run(run.id).state, "working");
  runs.ask(run.id, "p2", { toolCall: { title: "Run rm" }, options: [{ optionId: "yes", name: "Yes", kind: "allow_once" }] });
  runs.turnEnded(run.id, null);
  const [first, second] = runs.items(run.id).filter((item) => item.permission);
  assert.equal(first!.permission!.answer, "yes");
  assert.equal(second!.permission!.answer, "cancelled");
  assert.equal(runs.run(run.id).state, "idle");
});

test("the board carries a conversation between the page and the computer", async () => {
  const { store, runs, hub } = fresh();
  let server!: Server;
  const port: number = await new Promise((done) => { server = serve({ fetch: createApp(store, { runs, hub, sessionsRoot: join(tmpdir(), "x"), mediaRoot: join(tmpdir(), "x") }).fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)) as Server; });
  hub.attach(server);
  const base = `http://127.0.0.1:${port}/api`;
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  // Offline: nothing starts.
  assert.equal((await post("/boards/demo/cards/fix-the-thing/runs", { agent: "claude-code", text: "Go" })).status, 422);

  const computer = new WebSocket(`ws://127.0.0.1:${port}/api/computer`);
  await new Promise((done) => computer.once("open", done));
  const received: ToComputer[] = [];
  computer.on("message", (data) => received.push(JSON.parse(String(data)) as ToComputer));
  const say = (message: FromComputer) => computer.send(JSON.stringify(message));
  say({ type: "hello", computer: "pc", boards: [{ board: "demo", dir: "/work/demo" }], agents: ["claude-code", "codex"] });
  await until(async () => (await (await fetch(`${base}/boards/demo`)).json() as { computer: string | null }).computer === "pc");

  const started = await post("/boards/demo/cards/fix-the-thing/runs", { agent: "claude-code", text: "Go" });
  assert.equal(started.status, 201);
  const { run } = await started.json() as { run: { id: string } };
  await until(() => received.length === 1);
  const prompt = received[0]!;
  assert.equal(prompt.type, "prompt");
  assert.ok(prompt.type === "prompt" && prompt.cwd === "/work/demo" && prompt.sessionId === null && prompt.text.startsWith("Go") && prompt.text.includes("boardchief:demo/fix-the-thing"));

  // A page watching the run hears the agent's stream.
  const page = new WebSocket(`ws://127.0.0.1:${port}/api/socket`);
  await new Promise((done) => page.once("open", done));
  const heard: RunItem[] = [];
  page.on("message", (data) => { const text = String(data); if (text !== "changed") heard.push(...(JSON.parse(text) as { items: RunItem[] }).items); });
  page.send(JSON.stringify({ watch: run.id, since: 0 }));
  await until(() => heard.some((item) => item.kind === "user"));

  say({ type: "session", run: run.id, sessionId: "s-1", cwd: "/work/demo", config: [] });
  say({ type: "update", run: run.id, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On it." } } });
  say({ type: "turn", run: run.id, stopReason: "end_turn" });
  await until(() => heard.some((item) => item.text === "On it."));
  await until(async () => (await (await fetch(`${base}/runs/${run.id}`)).json() as { run: { state: string } }).run.state === "idle");

  // The next message resumes the agent's own session.
  await post(`/runs/${run.id}/messages`, { text: "And now?" });
  await until(() => received.length === 2);
  assert.deepEqual(received[1], { type: "prompt", run: run.id, agent: "claude-code", sessionId: "s-1", cwd: "/work/demo", text: "And now?", mentions: [], pictures: [], files: [], board: "demo", card: "fix-the-thing" });

  // The computer goes away mid-turn: the run stops, and the board says it is offline.
  computer.close();
  await until(async () => (await (await fetch(`${base}/runs/${run.id}`)).json() as { run: { state: string } }).run.state === "failed");
  assert.equal((await (await fetch(`${base}/boards/demo`)).json() as { computer: string | null }).computer, null);
  page.close();
  server.close();
});

async function until(check: () => boolean | Promise<boolean>, ms = 3_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out");
    await new Promise((done) => setTimeout(done, 20));
  }
}

test("a conversation is titled in the owner's words, without the board's note on the card", () => {
  const { runs } = fresh();
  const run = runs.start("demo", "fix-the-thing", "claude-code", "\nFix the login\nIt fails on Safari.");
  assert.equal(runs.run(run.id).title, "Fix the login");
  runs.update(run.id, { sessionUpdate: "session_info_update", title: "Say hi (This conversation is about the card “Fix the thing” · boardchief:demo/fix-the-thing. Rea" });
  assert.equal(runs.run(run.id).title, "Say hi");
});
