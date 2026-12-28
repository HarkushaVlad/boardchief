// Starts the board's server: the API, and the built page unless the page runs from Vite.
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "../core/db.ts";
import { Store } from "../core/store.ts";
import { accessConfigFromEnv, createAccessVerifier } from "./access.ts";
import { createApp } from "./app.ts";
import { demoApi } from "./demo.ts";
import { rereadArchive } from "../core/sessions.ts";
import { Hub } from "./socket.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: process.env.BOARDCHIEF_PORT ?? "4317" },
    host: { type: "string", default: process.env.BOARDCHIEF_HOST ?? "127.0.0.1" },
    data: { type: "string", default: process.env.BOARDCHIEF_DATA ?? resolve("data/boardchief.db") },
    dev: { type: "boolean", default: false },
  },
});

const store = new Store(openDb(values.data));
// The board has no login of its own. On this machine it needs none; anywhere else one must stand in
// front of it, and whoever puts the board there says so. Behind Cloudflare Access the server also checks
// Access's token, so a request that reaches it past Cloudflare is refused.
const access = accessConfigFromEnv();
const local = ["127.0.0.1", "::1", "localhost"].includes(values.host);
if (!local && !access && process.env.BOARDCHIEF_BEHIND_LOGIN !== "1") {
  throw new Error(`BoardChief has no login: on ${values.host} anyone who reaches it can read and change every board. Put a login in front of it (a reverse proxy with one), then set BOARDCHIEF_BEHIND_LOGIN=1.`);
}
// Agents' conversations are archived beside the database.
const sessionsRoot = join(dirname(resolve(values.data)), "sessions");
const verifyAccess = access ? createAccessVerifier(access) : undefined;
const mediaRoot = join(dirname(resolve(values.data)), "media");
// Conversations archived when transcripts were read differently get their titles and links again, once.
await rereadArchive(sessionsRoot);
const hub = new Hub(store);
const app = createApp(store, { local, sessionsRoot, mediaRoot, hub, ...(verifyAccess ? { verifyAccess } : {}) });
// Made-up boards to show the board to someone, a fresh copy on every visit (behind Access too).
app.route("/api/demo", demoApi());

const dist = resolve(import.meta.dirname, "../../dist");
if (!values.dev) {
  if (!existsSync(resolve(dist, "index.html"))) throw new Error(`No built page in ${dist}: run npm run build, or start with --dev and npm run dev:web.`);
  const page = readFileSync(resolve(dist, "index.html"), "utf8");
  app.use("/assets/*", serveStatic({ root: dist, onFound: (_path, c) => { c.header("Cache-Control", "public, max-age=31536000, immutable"); } }));
  app.use("*", serveStatic({ root: dist }));
  // Every other address is a page of the app: the router in the page decides what it shows.
  app.get("*", (c) => c.html(page, 200, { "Cache-Control": "no-cache" }));
}

const server = serve({ fetch: app.fetch, port: Number(values.port), hostname: values.host }, (info) => {
  console.log(`BoardChief on http://${info.address}:${info.port} (data: ${values.data})`);
});
hub.attach(server as import("node:http").Server, verifyAccess);
