// Moves cards to another board, creating that board if needed:
//   node src/admin/transfer-cards.ts --data <db> --from <board> --to <board> [--title <new board's title>] <card id>...
import { parseArgs } from "node:util";
import { openDb } from "../core/db.ts";
import { NotFoundError, Store } from "../core/store.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { data: { type: "string" }, from: { type: "string" }, to: { type: "string" }, title: { type: "string" } },
});
if (!values.data || !values.from || !values.to || !positionals.length) throw new Error("Usage: --data <db> --from <board> --to <board> [--title <title>] <card id>...");

const store = new Store(openDb(values.data));
try {
  store.board(values.to);
} catch (error) {
  if (!(error instanceof NotFoundError)) throw error;
  if (!values.title) throw new Error(`No board ${values.to}: pass --title to create it.`);
  store.createBoard({ id: values.to, title: values.title });
}
const moved = store.transferCards(values.from, positionals, values.to);
console.log(`Moved ${moved.length} cards from ${values.from} to ${values.to}:\n${moved.map((card) => `- ${card.id} (${card.status})`).join("\n")}`);
