// A board or a card gets another id: everything of it goes along, and what names the old id still finds it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/core/db.ts";
import { InvalidError, Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

/** Cards made before short ids keep the ones from their titles. */
function oldCard(store: Store, board: string, id: string, input: { title: string; details?: string }) {
  const card = store.createCard(board, input);
  store.db.prepare("UPDATE cards SET id = ? WHERE id = ?").run(id, card.id);
}

function fresh() {
  const store = new Store(openDb(":memory:"));
  store.createBoard({ id: "old", title: "Iskra" });
  store.createBoard({ id: "other", title: "Other" });
  oldCard(store, "old", "first", { title: "First" });
  oldCard(store, "old", "second", { title: "Second", details: "After boardchief:old/first, on old." });
  oldCard(store, "other", "else", { title: "Else", details: "See boardchief:old/first#d-123456." });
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

test("cards with ids in another alphabet get short ones; old links, texts and conversations lead to them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "boardchief-ids-"));
  const path = join(dir, "board.db");
  const old = openDb(path);
  // The database as it was before short ids.
  old.exec("DROP TABLE former_card_ids");
  const before = new Store(old);
  before.createBoard({ id: "iskra", title: "Iskra" });
  const voice = "голос-іскри";
  const link = `https://board.example.com/b/iskra/c/${encodeURIComponent(voice)}`;
  oldCard(before, "iskra", voice, { title: "Голос Іскри" });
  oldCard(before, "iskra", `${voice}-2`, { title: "Голос Іскри" });
  oldCard(before, "iskra", "plain", { title: "Plain", details: `boardchief:iskra/${voice}-2, boardchief:iskra/${voice}#d-123456, ${link}` });
  old.prepare("UPDATE cards SET blocked_by = ? WHERE id = 'plain'").run(voice);
  old.prepare("INSERT INTO decisions (board_id, id, card_id, at, by, text) VALUES ('iskra', 'd-123456', ?, '2026-12-01', 'owner', 'Yes')").run(voice);
  old.prepare("INSERT INTO unsorted (board_id, id, text, created_at, sorted_into) VALUES ('iskra', 'n-1', 'x', '2026-12-01', ?)").run(JSON.stringify([voice, "plain"]));
  old.exec("PRAGMA user_version = 9");
  old.close();

  const store = new Store(openDb(path));
  const id = store.currentCardId("iskra", voice);
  const second = store.currentCardId("iskra", `${voice}-2`);
  assert.match(id, /^c-[0-9a-f]{6}$/u);
  assert.equal(store.card("iskra", id).decisions.length, 1);
  const plain = store.card("iskra", "plain");
  assert.equal(plain.blockedBy, id);
  assert.equal(plain.details, `boardchief:iskra/${second}, boardchief:iskra/${id}#d-123456, https://board.example.com/b/iskra/c/${id}`);
  assert.deepEqual(store.unsorted("iskra", { sorted: true })[0]!.sortedInto, [id, "plain"]);
  assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);

  const root = join(dir, "sessions");
  mkdirSync(join(root, "codex"), { recursive: true });
  writeFileSync(join(root, "codex", "session-1.meta.json"), JSON.stringify({ agent: "codex", sessionId: "session-1", title: "Talk" }));
  const worked = (message: number) => [{ agent: "codex", sessionId: "session-1", board: "iskra", message, at: null }];
  writeFileSync(join(root, "links.json"), JSON.stringify({ version: 1, decisions: {}, cards: { [voice]: worked(3), [id]: worked(7), plain: worked(1) } }));
  const app = createApp(store, { ...live(store), sessionsRoot: root, mediaRoot: join(dir, "media") });
  const page = await app.request(`/b/iskra/c/${encodeURIComponent(voice)}/swipeview?x=1`);
  assert.deepEqual([page.status, page.headers.get("location")], [307, `/b/iskra/c/${id}/swipeview?x=1`]);
  const { sessions } = await (await app.request(`/api/boards/iskra/cards/${id}/sessions`)).json() as { sessions: { message: number; otherCards: number }[] };
  assert.deepEqual(sessions.map(({ message, otherCards }) => [message, otherCards]), [[7, 1]]);
  assert.equal(store.updateCard("iskra", second, { blockedBy: voice }).blockedBy, id);
});
