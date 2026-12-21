// The demo: every visit gets its own copy of the made-up boards; changes stay in that copy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { demoApi } from "../src/server/demo.ts";

const app = new Hono().route("/api/demo", demoApi());
const start = async () => ((await (await app.request("/api/demo", { method: "POST" })).json()) as { id: string }).id;

test("each demo visit starts from the same made-up boards, and changes stay in its own copy", async () => {
  const first = await start();
  const boards = (await (await app.request(`/api/demo/${first}/boards`)).json()) as { boards: Array<{ id: string; waiting: number }> };
  assert.deepEqual(boards.boards.map((board) => board.id).sort(), ["homelab", "zerno"]);
  assert.ok(boards.boards.find((board) => board.id === "zerno")!.waiting >= 3);

  const before = (await (await app.request(`/api/demo/${first}/boards/zerno`)).json()) as { cards: unknown[]; unsorted: number };
  assert.ok(before.cards.length > 15);
  assert.equal(before.unsorted, 2);
  const made = await app.request(`/api/demo/${first}/boards/zerno/cards`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Клацнув у демо" }) });
  assert.equal(made.status, 201);

  const second = await start();
  const fresh = (await (await app.request(`/api/demo/${second}/boards/zerno`)).json()) as { cards: unknown[] };
  assert.equal(fresh.cards.length, before.cards.length);
  const changed = (await (await app.request(`/api/demo/${first}/boards/zerno`)).json()) as { cards: unknown[] };
  assert.equal(changed.cards.length, before.cards.length + 1);

  assert.equal((await app.request("/api/demo/nope/boards")).status, 410);
});
