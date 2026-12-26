// A board gets another id: everything of it goes along, and what names the old id still finds it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/core/db.ts";
import { InvalidError, Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

function fresh() {
  const store = new Store(openDb(":memory:"));
  store.createBoard({ id: "old", title: "Iskra" });
  store.createBoard({ id: "other", title: "Other" });
  store.createCard("old", { title: "First" });
  store.createCard("old", { title: "Second", details: "After boardchief:old/first, on old." });
  store.createCard("other", { title: "Else", details: "See boardchief:old/first#d-123456." });
  store.updateCard("old", "second", { blockedBy: "first" });
  store.recordDecision("old", "first", { text: "As in boardchief:old/second.", by: "owner" });
  store.addUnsorted("old", { text: "A note" });
  return store;
}

test("a renamed board keeps its cards, decisions, history and dates", () => {
  const store = fresh();
  const before = store.card("old", "second");
  const events = store.events("old").length;
  store.renameBoard("old", "new");
  const after = store.card("new", "second");
  assert.deepEqual(after, { ...before, boardId: "new", details: "After boardchief:new/first, on old." });
  assert.equal(store.card("other", "else").details, "See boardchief:new/first#d-123456.");
  assert.equal(store.card("new", "first").decisions[0]!.text, "As in boardchief:new/second.");
  assert.equal(store.events("new").length, events + 1);
  assert.equal(store.unsorted("new").length, 1);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.throws(() => store.createBoard({ id: "old", title: "Old" }), InvalidError);
  assert.throws(() => store.renameBoard("other", "new"), InvalidError);
  assert.throws(() => store.renameBoard("other", "old"), InvalidError);
});

test("former ids follow later renames, and a board can get its id back", () => {
  const store = fresh();
  store.renameBoard("old", "new");
  store.renameBoard("new", "newer");
  assert.equal(store.currentBoardId("old"), "newer");
  store.renameBoard("newer", "old");
  assert.equal(store.currentBoardId("old"), "old");
  assert.equal(store.currentBoardId("newer"), "old");
});

test("when the files cannot move, nothing changes", () => {
  const store = fresh();
  assert.throws(() => store.renameBoard("old", "new", () => { throw new Error("disk"); }), /disk/u);
  assert.equal(store.cards("old").length, 2);
  assert.equal(store.currentBoardId("old"), "old");
});

test("old addresses lead to the new ones, and old conversations stay on the card", async () => {
  const store = fresh();
  const root = mkdtempSync(join(tmpdir(), "boardchief-rename-"));
  mkdirSync(join(root, "claude-code"), { recursive: true });
  writeFileSync(join(root, "claude-code", "session-1.meta.json"), JSON.stringify({ agent: "claude-code", sessionId: "session-1", title: "Talk" }));
  writeFileSync(join(root, "links.json"), JSON.stringify({ version: 1, decisions: {}, cards: { first: [{ agent: "claude-code", sessionId: "session-1", board: "old", message: 0, at: null }] } }));
  const app = createApp(store, { ...live(store), sessionsRoot: root, mediaRoot: join(root, "media") });
  store.renameBoard("old", "new");
  const page = await app.request("/b/old/c/first?x=1");
  assert.equal(page.status, 307);
  assert.equal(page.headers.get("location"), "/b/new/c/first?x=1");
  assert.equal((await app.request("/api/boards/old", { method: "PATCH" })).headers.get("location"), "/api/boards/new");
  const { sessions } = await (await app.request("/api/boards/new/cards/first/sessions")).json() as { sessions: unknown[] };
  assert.equal(sessions.length, 1);
});
