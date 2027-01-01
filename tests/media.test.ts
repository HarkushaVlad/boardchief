// Agents attach pictures and videos to a review; the owner can take a saved answer back.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";
import type { Card } from "../src/core/model.ts";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "boardchief-media-"));
  const store = new Store(openDb(join(dir, "board.db")));
  store.createBoard({ id: "demo", title: "Demo" });
  const card = store.createCard("demo", { title: "New header" });
  const app = createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media") });
  const json = (path: string, body: unknown) => app.request(`/api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { store, card, app, json };
}

/** A real screenshot-sized PNG: 3000 × 1500. */
const PNG = new Uint8Array(await sharp({ create: { width: 3000, height: 1500, channels: 3, background: { r: 30, g: 60, b: 200 } } }).png().toBuffer());

test("a screenshot uploaded by the agent shows in the review and is served back", async () => {
  const { card, app, json } = setup();
  const upload = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "image/png", "x-file-name": encodeURIComponent("header dark.png") }, body: PNG });
  assert.equal(upload.status, 201);
  const { media } = await upload.json() as { media: { id: string; name: string; type: string; size: number; width: number; height: number; thumb: boolean } };
  // Kept small: WebP, at most 2560px on the longest side, with a 720px copy for previews.
  assert.deepEqual([media.name, media.type, media.width, media.height, media.thumb], ["header dark.webp", "image/webp", 2560, 1280, true]);
  assert.ok(media.size < PNG.length);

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
  assert.equal(review.checks[1]!.media![0]!.type, "image/webp");

  const served = await app.request(`/api/boards/demo/media/${media.id}`);
  assert.equal(served.headers.get("content-type"), "image/webp");
  assert.equal((await sharp(new Uint8Array(await served.arrayBuffer())).metadata()).width, 2560);
  const small = await app.request(`/api/boards/demo/media/${media.id}?thumb`);
  assert.equal((await sharp(new Uint8Array(await small.arrayBuffer())).metadata()).width, 720);
});

test("a broken picture is refused, not stored", async () => {
  const { app } = setup();
  const broken = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "image/png" }, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) });
  assert.equal(broken.status, 422);
});

test("the owner attaches a picture to an answer, and it goes on their turn", async () => {
  const { store, card, app, json } = setup();
  store.askOwner("demo", card.id, { checks: ["Open it"] });
  const upload = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "image/png", "x-file-name": "bug.png" }, body: PNG });
  const { media } = await upload.json() as { media: { id: string } };
  const sent = await json(`/boards/demo/cards/${card.id}/review/respond`, { verdict: "send-back", media: [media.id] });
  assert.equal(sent.status, 200);
  const turn = (await sent.json() as { card: Card }).card.review!.thread.at(-1)!;
  assert.deepEqual([turn.by, turn.media?.[0]?.id], ["owner", media.id]);
});

test("only kinds the board keeps, and only files of this board", async () => {
  const { card, app, json } = setup();
  const script = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "application/javascript", "x-file-name": "run.js" }, body: "hi" });
  assert.equal(script.status, 422);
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

test("an answer is kept as given, stays the owner's to change, and goes with the next send", async () => {
  const { store, card } = setup();
  store.askOwner("demo", card.id, { questions: [{ prompt: "Colour?", kind: "choice", options: ["Red", "Blue"] }], checks: ["Open it"] });
  const kept = store.respondToReview("demo", card.id, { verdict: "save", answers: { q1: "Red" } });
  assert.deepEqual([kept.review!.questions[0]!.answer, kept.review!.questions[0]!.saved], ["Red", true]);
  const sent = store.respondToReview("demo", card.id, { verdict: "send-back", checks: { c1: "Blank page" } });
  assert.equal(sent.review!.questions[0]!.saved, undefined);
  assert.match(sent.review!.thread.at(-1)!.text!, /Colour\? → Red/u);
});

test("documents are kept as sent and download under their name; unknown kinds are refused", async () => {
  const { app } = setup();
  const md = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent("план.md") }, body: new TextEncoder().encode("# План") });
  assert.equal(md.status, 201);
  const { media } = await md.json() as { media: { id: string; type: string } };
  assert.equal(media.type, "text/markdown");
  const served = await app.request(`/api/boards/demo/media/${media.id}`);
  assert.equal(await served.text(), "# План");
  assert.match(served.headers.get("content-disposition") ?? "", /^attachment; filename\*=UTF-8''%D0%BF/u);
  assert.equal(served.headers.get("x-content-type-options"), "nosniff");
  const html = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "text/html", "x-file-name": "page.html" }, body: "<script></script>" });
  assert.equal(html.status, 422);
});

test("pictures can be attached directly to a card on create and update", async () => {
  const { app, json } = setup();
  const upload = await app.request("/api/boards/demo/media", { method: "POST", headers: { "content-type": "image/png", "x-file-name": "ref.png" }, body: PNG });
  assert.equal(upload.status, 201);
  const { media } = await upload.json() as { media: { id: string; name: string } };

  const created = await json("/boards/demo/cards", { title: "With ref", media: [{ id: media.id, caption: "Reference" }] });
  assert.equal(created.status, 201);
  const createdCard = (await created.json() as { card: Card }).card;
  assert.equal(createdCard.media.length, 1);
  assert.deepEqual([createdCard.media[0]!.id, createdCard.media[0]!.caption], [media.id, "Reference"]);

  const cleared = await app.request(`/api/boards/demo/cards/${createdCard.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ media: [] }),
  });
  assert.equal(cleared.status, 200);
  assert.deepEqual((await cleared.json() as { card: Card }).card.media, []);

  const reattached = await app.request(`/api/boards/demo/cards/${createdCard.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ media: [media.id] }),
  });
  assert.equal(reattached.status, 200);
  assert.equal((await reattached.json() as { card: Card }).card.media[0]!.id, media.id);

  const missing = await app.request(`/api/boards/demo/cards/${createdCard.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ media: ["m-000000000000"] }),
  });
  assert.equal(missing.status, 404);
});
