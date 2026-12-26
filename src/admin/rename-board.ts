// Gives a board another id, with its files; links with the old id still open:
//   node src/admin/rename-board.ts --data <db> --from <board> --to <new id>
import { existsSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "../core/db.ts";
import { Store } from "../core/store.ts";

const { values } = parseArgs({ options: { data: { type: "string" }, from: { type: "string" }, to: { type: "string" } } });
if (!values.data || !values.from || !values.to) throw new Error("Usage: --data <db> --from <board> --to <new id>");
if (!existsSync(values.data)) throw new Error(`No database ${values.data}.`);

const { from, to } = values;
const media = join(dirname(resolve(values.data)), "media");
const board = new Store(openDb(values.data)).renameBoard(from, to, () => {
  if (existsSync(join(media, to))) throw new Error(`${join(media, to)} is already there.`);
  if (existsSync(join(media, from))) renameSync(join(media, from), join(media, to));
});
console.log(`${from} is now ${board.id} (${board.title}). Put "board": "${board.id}" in the project's .boardchief/project.json.`);
