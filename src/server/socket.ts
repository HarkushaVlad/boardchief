// The board's live connection to open pages, over WebSocket (/api/socket). A page hears "changed"
// when anything on the server changes, and "session" when an archived agent conversation grows, so a
// page showing it reads the new part. A socket, not a stream: a page that closes it is an ordinary
// close for the reverse proxy, where an aborted stream is logged as a failed response. Every change
// from any process reaches it, because it watches SQLite's data_version. It passes Cloudflare Access
// where the board sits behind it.
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";

export class Hub {
  private readonly store: Store;
  private readonly pages = new WebSocketServer({ noServer: true });

  constructor(store: Store) {
    this.store = store;
  }

  /** Takes the WebSocket upgrades of an HTTP server and starts telling pages about changes. */
  attach(server: Server, verifyAccess?: (token: string | undefined) => Promise<unknown>) {
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head) => {
      const path = new URL(request.url ?? "/", "http://board").pathname;
      if (path !== "/api/socket") return refuse(socket, 404, "Not Found");
      if (!sameOrigin(request.headers.origin, request.headers.host ?? "")) return refuse(socket, 403, "Forbidden");
      const token = request.headers["cf-access-jwt-assertion"];
      (verifyAccess ? verifyAccess(typeof token === "string" ? token : undefined) : Promise.resolve()).then(
        () => this.pages.handleUpgrade(request, socket, head, (ws) => this.pages.emit("connection", ws)),
        (error: unknown) => refuse(socket, 403, error instanceof AccessDenied ? "Forbidden" : "Access check failed"),
      );
    });

    let version = dataVersion(this.store);
    const timer = setInterval(() => {
      const next = dataVersion(this.store);
      if (next === version) return;
      version = next;
      this.changed();
    }, 500);
    timer.unref();
    // Keeps idle connections open through proxies that drop silent ones.
    const ping = setInterval(() => {
      for (const client of this.pages.clients) client.ping();
    }, 30_000);
    ping.unref();
  }

  /** Every open page reads the board again. */
  changed() {
    for (const client of this.pages.clients) if (client.readyState === client.OPEN) client.send("changed");
  }

  /** A conversation in the archive grew: pages showing it read its new part. */
  sessionChanged(agent: string, sessionId: string) {
    const text = JSON.stringify({ type: "session", agent, sessionId });
    for (const client of this.pages.clients) if (client.readyState === client.OPEN) client.send(text);
  }
}

/** Whether a request comes from the board's own page, or from no page at all (an agent, a script). */
export function sameOrigin(origin: string | undefined, host: string): boolean {
  return !origin || (URL.canParse(origin) && new URL(origin).host === host);
}

function refuse(socket: Duplex, status: number, text: string) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Changes when any connection, this process's or another's, commits a write. */
export function dataVersion(store: Store): string {
  const pragma = (store.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  const latest = (store.db.prepare("SELECT max(id) AS id FROM events").get() as { id: number | null }).id ?? 0;
  return `${pragma}:${latest}`;
}
