import assert from "node:assert/strict";
import test from "node:test";
import { openDb } from "../src/core/db.ts";
import { InvalidError, NotFoundError, Store } from "../src/core/store.ts";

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
  assert.deepEqual(store.cards("iskra").map((card) => card.id), [first.id, second.id, last.id]);
  store.moveCard("iskra", last.id, { status: "backlog", afterId: null });
  assert.deepEqual(store.cards("iskra").map((card) => card.id), [last.id, first.id, second.id]);
});

test("a card's id is short and the same in any alphabet", () => {
  const store = fresh();
  assert.match(store.createCard("iskra", { title: "Голос Іскри" }).id, /^c-[0-9a-f]{6}$/u);
  assert.equal(store.createBoard({ title: "Lip sync: visemes!" }).id, "lip-sync-visemes");
  assert.match(store.createBoard({ title: "Іскра" }).id, /^b-[0-9a-f]{6}$/u);
  assert.throws(() => store.createBoard({ id: "іскра", title: "Іскра" }), InvalidError);
});

test("moving to Done stamps completion; moving back clears it", () => {
  const store = fresh();
  const alpha = store.createCard("iskra", { title: "Alpha" }).id;
  assert.ok(store.moveCard("iskra", alpha, { status: "done" }).completedAt);
  assert.equal(store.moveCard("iskra", alpha, { status: "todo" }).completedAt, null);
});

test("the card layout fields are cleaned", () => {
  const store = fresh();
  const card = store.createCard("iskra", { title: "Alpha", goal: "  Ship it. ", doneWhen: ["- Runs", "Runs", " "] });
  assert.equal(card.goal, "Ship it.");
  assert.deepEqual(card.doneWhen, ["Runs"]);
  assert.throws(() => store.updateCard("iskra", card.id, { blockedBy: "nope" }), NotFoundError);
});

test("a drag in a sorted column sets the whole column's order", () => {
  const store = fresh();
  const [a, b, c] = ["A", "B", "C"].map((title) => store.createCard("iskra", { title, position: "bottom" }).id) as [string, string, string];
  store.orderColumn("iskra", "backlog", [c, a, b]);
  assert.deepEqual(store.cards("iskra").filter((card) => card.status === "backlog").sort((x, y) => (x.rank < y.rank ? -1 : 1)).map((card) => card.id), [c, a, b]);
  assert.throws(() => store.orderColumn("iskra", "backlog", [c, a]), InvalidError);
});

test("decisions are recorded, amended and withdrawn; history records each change", () => {
  const store = fresh();
  const alpha = store.createCard("iskra", { title: "Alpha" }).id;
  const decision = store.recordDecision("iskra", alpha, { text: "Use SQLite.", rejected: "JSON files.", by: "owner" }, "agent");
  const amended = store.recordDecision("iskra", alpha, { decisionId: decision.id, commits: ["ABC1234"] }, "agent");
  assert.equal(amended.at, decision.at);
  assert.deepEqual(amended.commits, ["abc1234"]);
  assert.equal(store.card("iskra", alpha).decisions.length, 1);
  assert.throws(() => store.recordDecision("iskra", alpha, { text: "x", commits: ["nope"] }), InvalidError);
  store.withdrawDecision("iskra", alpha, decision.id);
  assert.equal(store.card("iskra", alpha).decisions.length, 0);
  assert.deepEqual(store.events("iskra").map((event) => event.kind), ["decision.withdraw", "decision.edit", "decision.add", "card.create", "board.create"]);
});

test("the agent asks, the owner answers: done, send back, or save for later", () => {
  const store = fresh();
  const alpha = store.createCard("iskra", { title: "Alpha", status: "in-progress" }).id;
  const asked = store.askOwner("iskra", alpha, {
    note: "Built the page.",
    questions: [{ prompt: "Keep the blue?", kind: "yes-no" }, { prompt: "Which font?", kind: "choice", options: ["Inter", "Geist"] }],
    checks: ["Open the page", "Resize to a phone"],
  });
  assert.equal(asked.status, "review");
  assert.equal(asked.review?.waitingOn, "owner");

  const saved = store.respondToReview("iskra", alpha, { verdict: "save", answers: { q1: "yes" }, checks: { c1: true } });
  assert.equal(saved.status, "review");
  assert.equal(saved.review?.waitingOn, "owner");
  assert.equal(saved.review?.questions[0]?.answer, "yes");
  // A choice can be answered in the owner's own words when no option fits.
  assert.equal(store.respondToReview("iskra", alpha, { verdict: "save", answers: { q2: "Neither: a serif" } }).review?.questions[1]?.answer, "Neither: a serif");
  assert.throws(() => store.respondToReview("iskra", alpha, { verdict: "save", answers: { q1: "maybe" } }), InvalidError);
  assert.throws(() => store.respondToReview("iskra", alpha, { verdict: "send-back" }), InvalidError);

  const back = store.respondToReview("iskra", alpha, { verdict: "send-back", checks: { c2: "The menu overlaps the title." } });
  assert.equal(back.status, "todo");
  assert.equal(back.review?.waitingOn, "agent");
  assert.match(back.review?.thread.at(-1)?.text ?? "", /✗ Resize to a phone: The menu overlaps the title\./u);

  // Done waits while a step has a problem.
  store.askOwner("iskra", alpha, { note: "Tried again." });
  assert.throws(() => store.respondToReview("iskra", alpha, { verdict: "done", checks: { c2: "Still overlaps." } }), /problem/u);
  // Handed over again, the step is the owner's to check again; done goes through.
  const fixed = store.askOwner("iskra", alpha, { note: "Fixed the menu." });
  assert.equal(fixed.review?.checks[1]?.problem, null);
  const done = store.respondToReview("iskra", alpha, { verdict: "done" });
  assert.equal(done.status, "done");
  assert.equal(done.review?.waitingOn, null);
  assert.ok(done.completedAt);
});

test("the owner can move a reviewed card to another column", () => {
  const store = fresh();
  const beta = store.createCard("iskra", { title: "Beta", status: "in-progress" }).id;
  store.askOwner("iskra", beta, { checks: ["Open it"] });
  assert.throws(() => store.respondToReview("iskra", beta, { verdict: "move", moveTo: "done" }), InvalidError);
  const moved = store.respondToReview("iskra", beta, { verdict: "move", moveTo: "backlog", checks: { c1: true } });
  assert.equal(moved.status, "backlog");
  assert.equal(moved.review?.waitingOn, null);
  assert.equal(moved.review?.checks[0]?.done, true);
  assert.equal(moved.review?.thread.at(-1)?.kind, "moved");
});

test("an agent cannot mark a card done", () => {
  const store = fresh();
  const gamma = store.createCard("iskra", { title: "Gamma", status: "in-progress" }).id;
  assert.throws(() => store.moveCard("iskra", gamma, { status: "done" }, "agent"), InvalidError);
  assert.equal(store.moveCard("iskra", gamma, { status: "done" }, "owner").status, "done");
});

test("cards move to another board with their decisions and review", () => {
  const store = fresh();
  store.createBoard({ id: "tools", title: "Tools" });
  const swipe = store.createCard("iskra", { title: "Swipe", status: "todo" }).id;
  const voice = store.createCard("iskra", { title: "Voice", status: "todo" }).id;
  store.updateCard("iskra", voice, { blockedBy: swipe });
  store.recordDecision("iskra", swipe, { text: "Motion for gestures.", by: "owner" });
  store.askOwner("iskra", swipe, { checks: ["Swipe right"] });
  const moved = store.transferCards("iskra", [swipe], "tools");
  assert.deepEqual(moved.map((card) => card.id), [swipe]);
  assert.equal(store.card("tools", swipe).decisions.length, 1);
  assert.equal(store.card("tools", swipe).review?.waitingOn, "owner");
  assert.equal(store.card("iskra", voice).blockedBy, null);
  assert.deepEqual(store.cards("iskra").map((card) => card.id), [voice]);
  assert.throws(() => store.transferCards("iskra", ["nope"], "tools"), NotFoundError);
});

test("an answer the owner gave in a chat is recorded as theirs, marked as from the chat, and can mark the card done", () => {
  const store = fresh();
  const chat = store.createCard("iskra", { title: "Chat", status: "in-progress" }).id;
  store.askOwner("iskra", chat, { questions: [{ prompt: "Ship it?", kind: "yes-no" }], checks: ["Open the page"] });
  const done = store.respondToReview("iskra", chat, { verdict: "done", answers: { q1: "yes" }, checks: { c1: true }, inChat: true });
  assert.equal(done.status, "done");
  assert.equal(done.review?.thread.at(-1)?.by, "owner");
  assert.equal(done.review?.thread.at(-1)?.inChat, true);
});

test("the owner can say a card is done in a chat with no hand-over before", () => {
  const store = fresh();
  const quick = store.createCard("iskra", { title: "Quick", status: "in-progress" }).id;
  const done = store.respondToReview("iskra", quick, { verdict: "done", inChat: true });
  assert.equal(done.status, "done");
});

test("each board counts the cards that wait on the owner", () => {
  const store = fresh();
  const asked = store.createCard("iskra", { title: "Asked", status: "in-progress" }).id;
  store.createCard("iskra", { title: "Quiet", status: "in-progress" });
  store.askOwner("iskra", asked, { note: "Look." });
  assert.deepEqual(store.waitingOnOwner(), { iskra: 1 });
});

test("Unsorted notes wait until an agent sorts them into cards", () => {
  const store = fresh();
  assert.throws(() => store.addUnsorted("iskra", { text: "  " }), InvalidError);
  const first = store.addUnsorted("iskra", { text: "Голос гостя\nТемна тема" });
  const second = store.addUnsorted("iskra", { text: "Ще одна" });
  assert.deepEqual(store.unsortedCount(), { iskra: 2 });
  const card = store.createCard("iskra", { title: "Голос гостя" }, "agent");
  assert.throws(() => store.markSorted("iskra", [first.id], ["nope"]), NotFoundError);
  const [sorted] = store.markSorted("iskra", [first.id], [card.id]);
  assert.deepEqual(sorted!.sortedInto, [card.id]);
  assert.deepEqual(store.unsorted("iskra").map((note) => note.id), [second.id]);
  assert.equal(store.unsorted("iskra", { sorted: true }).length, 2);
  assert.equal(store.editUnsorted("iskra", second.id, { text: "Виправлена" }).text, "Виправлена");
  assert.throws(() => store.editUnsorted("iskra", first.id, { text: "Пізно" }), InvalidError);
  store.removeUnsorted("iskra", second.id);
  assert.deepEqual(store.unsortedCount(), {});
});

test("cards remember their git branch, and several cards may share one", () => {
  const store = fresh();
  const a = store.createCard("iskra", { title: "First", branch: "feat/voice" });
  const b = store.createCard("iskra", { title: "Second" });
  assert.equal(a.branch, "feat/voice");
  assert.equal(b.branch, null);

  const moved = store.moveCard("iskra", b.id, { status: "in-progress", branch: "feat/voice" }, "agent");
  assert.equal(moved.branch, "feat/voice");
  assert.equal(store.card("iskra", a.id).branch, "feat/voice");

  const cleared = store.updateCard("iskra", a.id, { branch: null });
  assert.equal(cleared.branch, null);
});

test("cards keep commit hashes and merge new ones on review hand-over", () => {
  const store = fresh();
  const card = store.createCard("iskra", { title: "Commits", status: "in-progress", commits: ["ABCDEF1"] });
  assert.deepEqual(card.commits, ["abcdef1"]);
  assert.throws(() => store.updateCard("iskra", card.id, { commits: ["not-a-hash"] }), InvalidError);

  const asked = store.askOwner("iskra", card.id, { note: "Ready.", commits: ["abcdef1", "1234567"] }, "agent");
  assert.deepEqual(asked.commits, ["abcdef1", "1234567"]);
});

test("retired owner and agent tags are stripped on create and update", () => {
  const store = fresh();
  const card = store.createCard("iskra", { title: "Tags", tags: ["agent", "Owner", "avatar", "motion"] });
  assert.deepEqual(card.tags, ["avatar", "motion"]);

  const updated = store.updateCard("iskra", card.id, { tags: ["owner", "AGENT", "ui"] });
  assert.deepEqual(updated.tags, ["ui"]);
});

test("cards default to no color, accept fixed colors, clear back to null, and reject unknown colors", () => {
  const store = fresh();
  const plain = store.createCard("iskra", { title: "Plain" });
  assert.equal(plain.color, null);

  const blue = store.createCard("iskra", { title: "Colored", color: "Blue" });
  assert.equal(blue.color, "blue");

  const red = store.updateCard("iskra", plain.id, { color: "red" }, "agent");
  assert.equal(red.color, "red");

  const cleared = store.updateCard("iskra", red.id, { color: null });
  assert.equal(cleared.color, null);

  assert.throws(() => store.updateCard("iskra", plain.id, { color: "magenta" }), InvalidError);
});

test("cards default to no type, accept fixed types, clear back to null, and reject unknown types", () => {
  const store = fresh();
  const plain = store.createCard("iskra", { title: "Plain" });
  assert.equal(plain.type, null);

  const bug = store.createCard("iskra", { title: "Crash on start", type: "Bug" });
  assert.equal(bug.type, "bug");

  const refactor = store.updateCard("iskra", plain.id, { type: "refactor" }, "agent");
  assert.equal(refactor.type, "refactor");

  const cleared = store.updateCard("iskra", refactor.id, { type: null });
  assert.equal(cleared.type, null);

  assert.throws(() => store.updateCard("iskra", plain.id, { type: "epic" }), InvalidError);
});
