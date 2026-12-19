// Agents attach pictures and videos to a review; the owner can take a saved answer back.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import type { Card } from "../src/core/model.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "boardchief-media-"));
  const store = new Store(openDb(join(dir, "board.db")));
  store.createBoard({ id: "demo", title: "Demo" });
  const card = store.createCard("demo", { title: "New header" });
  const app = createApp(store, { sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media") });
  const json = (path: string, body: unknown) => app.request(`/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { store, card, app, json };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("a screenshot uploaded by the agent shows in the review and is served back", async () => {
  const { card, app, json } = setup();
  const upload = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "image/png", "x-file-name": encodeURIComponent("header dark.png") }, body: PNG });
  assert.equal(upload.status, 201);
  const { media } = await upload.json() as { media: { id: string; name: string } };
  assert.equal(media.name, "header dark.png");

  const asked = await json(`/boards/demo/cards/${card.id}/review/ask`, {
    note: "The header is done.",
    media: [{ id: media.id, caption: "Dark theme" }],
    questions: [{ prompt: "Which logo?", kind: "choice", options: ["A", "B"], media: [media.id, media.id] }],
    checks: ["Open the page", { text: "Toggle the theme", media: [media.id] }],
  });
  assert.equal(asked.status, 200);
  const review = (await asked.json() as { card: Card }).card.review!;
  assert.equal(review.thread.at(-1)!.media![0]!.caption, "Dark theme");
  assert.equal(review.questions[0]!.media!.length, 2);
  assert.equal(review.checks[0]!.media, undefined);
  assert.equal(review.checks[1]!.media![0]!.type, "image/png");

  const served = await app.request(`/api/boards/demo/media/${media.id}`);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.deepEqual(new Uint8Array(await served.arrayBuffer()), PNG);
});

test("only pictures and videos, and only files of this board", async () => {
  const { card, app, json } = setup();
  const text = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" });
  assert.equal(text.status, 422);
  const unknown = await json(`/boards/demo/cards/${card.id}/review/ask`, { note: "x", media: ["m-000000000000"] });
  assert.equal(unknown.status, 404);
});

test("the owner takes back a saved step result and answer", async () => {
  const { store, card } = setup();
  store.askOwner("demo", card.id, { questions: [{ prompt: "Ship it?", kind: "yes-no" }], checks: ["Open it"] });
  store.respondToReview("demo", card.id, { verdict: "save", answers: { q1: "yes" }, checks: { c1: true } });
  const after = store.respondToReview("demo", card.id, { verdict: "save", answers: { q1: null }, checks: { c1: false } });
  assert.equal(after.review!.questions[0]!.answer, null);
  assert.deepEqual([after.review!.checks[0]!.done, after.review!.checks[0]!.problem], [false, null]);
});
