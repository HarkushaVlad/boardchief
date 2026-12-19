// The conversations and live connections an app under test needs.
import { Runs } from "../src/core/runs.ts";
import type { Store } from "../src/core/store.ts";
import { Hub } from "../src/server/socket.ts";

export function live(store: Store) {
  const runs = new Runs(store);
  return { runs, hub: new Hub(store, runs) };
}
