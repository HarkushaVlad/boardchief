import assert from "node:assert/strict";
import test from "node:test";
import { openDb } from "../src/core/db.ts";
import { InvalidError, Store } from "../src/core/store.ts";

function fresh() {
  const store = new Store(openDb(":memory:"));
  store.createBoard({ title: "Iskra" });
  return store;
}

test("cards are created at the top of their column and keep manual order", () => {
  const store = fresh();
  const first = store.createCard("iskra", { title: "First" });
  const second = store.createCard("iskra", { title: "Second" });
  const last = store.createCard("iskra", { title: "Last", position: "bottom" });
  assert.deepEqual(store.cards("iskra").map((card) => card.id), [second.id, first.id, last.id]);
  store.moveCard("iskra", second.id, { status: "backlog", afterId: first.id });
  assert.deepEqual(store.cards("iskra").map((card) => card.id), ["first", "second", "last"]);
  store.moveCard("iskra", "last", { status: "backlog", afterId: null });
  assert.deepEqual(store.cards("iskra").map((card) => card.id), ["last", "first", "second"]);
});

test("ids come from titles and stay unique", () => {
  const store = fresh();
  assert.equal(store.createCard("iskra", { title: "Lip sync: visemes!" }).id, "lip-sync-visemes");
  assert.equal(store.createCard("iskra", { title: "Lip sync visemes" }).id, "lip-sync-visemes-2");
  assert.equal(store.createCard("iskra", { title: "Голос Іскри" }).id, "голос-іскри");
});

test("moving to Done stamps completion; moving back clears it", () => {
  const store = fresh();
  store.createCard("iskra", { title: "Alpha" });
  assert.ok(store.moveCard("iskra", "alpha", { status: "done" }).completedAt);
  assert.equal(store.moveCard("iskra", "alpha", { status: "todo" }).completedAt, null);
});

test("the card layout fields are cleaned; groups hold cards one level deep", () => {
  const store = fresh();
  store.createCard("iskra", { title: "Voice", isGroup: true });
  const card = store.createCard("iskra", { title: "Alpha", groupId: "voice", goal: "  Ship it. ", doneWhen: ["- Runs", "Runs", " "] });
  assert.equal(card.goal, "Ship it.");
  assert.deepEqual(card.doneWhen, ["Runs"]);
  assert.throws(() => store.updateCard("iskra", "voice", { groupId: "voice" }), InvalidError);
  assert.throws(() => store.createCard("iskra", { title: "Beta", groupId: "alpha" }), InvalidError);
});

test("decisions are recorded, amended and withdrawn; history records each change", () => {
  const store = fresh();
  store.createCard("iskra", { title: "Alpha" });
  const decision = store.recordDecision("iskra", "alpha", { text: "Use SQLite.", rejected: "JSON files.", by: "owner" }, "agent");
  const amended = store.recordDecision("iskra", "alpha", { decisionId: decision.id, commits: ["ABC1234"] }, "agent");
  assert.equal(amended.at, decision.at);
  assert.deepEqual(amended.commits, ["abc1234"]);
  assert.equal(store.card("iskra", "alpha").decisions.length, 1);
  assert.throws(() => store.recordDecision("iskra", "alpha", { text: "x", commits: ["nope"] }), InvalidError);
  store.withdrawDecision("iskra", "alpha", decision.id);
  assert.equal(store.card("iskra", "alpha").decisions.length, 0);
  assert.deepEqual(store.events("iskra").map((event) => event.kind), ["decision.withdraw", "decision.edit", "decision.add", "card.create", "board.create"]);
});
