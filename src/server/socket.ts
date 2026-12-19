// Tells open pages that something changed, so they read the board again. A WebSocket on
// /api/socket, not a stream: a page that closes it is an ordinary close for the reverse proxy,
// where an aborted stream is logged as a failed response. Every change from any process reaches it,
// because it watches SQLite's data_version.
import type { Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import type { Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";

export function attachChanges(server: Server, store: Store, verifyAccess?: (token: string | undefined) => Promise<unknown>) {
  const sockets = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket: Duplex, head) => {
    if (new URL(request.url ?? "/", "http://board").pathname !== "/api/socket") return refuse(socket, 404, "Not Found");
    const token = request.headers["cf-access-jwt-assertion"];
    (verifyAccess ? verifyAccess(typeof token === "string" ? token : undefined) : Promise.resolve()).then(
      () => sockets.handleUpgrade(request, socket, head, (ws) => sockets.emit("connection", ws)),
      (error: unknown) => refuse(socket, 403, error instanceof AccessDenied ? "Forbidden" : "Access check failed"),
    );
  });

  let version = dataVersion(store);
  const timer = setInterval(() => {
    const next = dataVersion(store);
    if (next === version) return;
    version = next;
    for (const client of sockets.clients) if (client.readyState === client.OPEN) client.send("changed");
  }, 500);
  timer.unref();
  // Keeps idle connections open through proxies that drop silent ones.
  const ping = setInterval(() => { for (const client of sockets.clients) client.ping(); }, 30_000);
  ping.unref();
  return sockets;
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
