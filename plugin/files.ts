// Files between this computer and a board: the board's tools take and name files by id, since the
// board cannot reach the agent's disk. The hooks tell the agent about this command.
//
//   node plugin/files.ts attach <board> <path>...   uploads; prints an id for each
//   node plugin/files.ts get <board> <id>...        saves; prints the path of each
import { download, upload } from "./connection.ts";

const [action, board, ...names] = process.argv.slice(2);
if (!board || !names.length || (action !== "attach" && action !== "get")) {
  console.error("Usage: files.ts attach <board> <path>... | files.ts get <board> <id>...");
  process.exit(1);
}
try {
  for (const name of names) {
    console.log(action === "attach" ? `${(await upload(board, name)).id}  ${name}` : `${name}  ${await download(board, name)}`);
  }
} catch (failure) {
  console.error(failure instanceof Error ? failure.message : String(failure));
  process.exit(1);
}
