// The live connections an app under test needs.
import type { Store } from "../src/core/store.ts";
import { Hub } from "../src/server/socket.ts";

export function live(store: Store) {
  return { hub: new Hub(store) };
}
