// The demo: made-up boards to show BoardChief to someone, at /demo. Each visit (each page load)
// gets its own copy in memory, so anything clicked there is gone on reload and the real boards are
// never touched. The page asks for a copy (POST /api/demo) and then talks to /api/demo/<id>/...,
// which is the board's usual API over that copy. Copies left alone for a while are dropped.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { openDb } from "../core/db.ts";
import { Store } from "../core/store.ts";
import { createApp } from "./app.ts";
import { seedDemo } from "./demo-seed.ts";
import type { Hub } from "./socket.ts";

interface Copy { app: Hono; dir: string; used: number }

/** A copy left alone this long is dropped; at most this many are kept at once. */
const IDLE_MS = 30 * 60_000;
const MAX_COPIES = 20;

/** The demo page gets no live updates: it is one person clicking, and the page reloads itself. */
const quietHub = { changed() {}, sessionChanged() {} } as unknown as Hub;

export function demoApi(): Hono {
  const copies = new Map<string, Copy>();

  const drop = (id: string) => {
    const copy = copies.get(id);
    if (!copy) return;
    copies.delete(id);
    rmSync(copy.dir, { recursive: true, force: true });
  };
  const sweep = () => {
    const now = Date.now();
    for (const [id, copy] of copies) if (now - copy.used > IDLE_MS) drop(id);
    const oldest = [...copies].sort((a, b) => a[1].used - b[1].used);
    while (copies.size >= MAX_COPIES) drop(oldest.shift()![0]);
  };
  setInterval(sweep, 60_000).unref();

  const demo = new Hono();
  demo.post("/", async (c) => {
    sweep();
    const id = randomBytes(8).toString("hex");
    const dir = mkdtempSync(join(tmpdir(), "boardchief-demo-"));
    const store = new Store(openDb(":memory:"));
    await seedDemo(store, join(dir, "media"));
    copies.set(id, { app: createApp(store, { sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media"), hub: quietHub }), dir, used: Date.now() });
    return c.json({ id }, 201);
  });
  demo.all("/:id/*", (c) => {
    const id = c.req.param("id");
    const copy = copies.get(id);
    if (!copy) return c.json({ error: "This demo has expired: reload the page for a fresh one." }, 410);
    copy.used = Date.now();
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(`/api/demo/${id}`, "/api");
    return copy.app.fetch(new Request(url, c.req.raw));
  });
  return demo;
}
