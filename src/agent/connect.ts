// Switches BoardChief on for a project: finds or creates its board on the server and names it in
// .boardchief/project.json at the project's top (its git checkout, or the folder). From then on the
// MCP server shows its tools there, Claude Code's hooks give the session its orientation, and the
// conversations upload. Prints the board's link and the rules agents work by.
//
//   node src/agent/connect.ts [--project <dir>] [--board <id>] [--title <title>]
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Board } from "../core/model.ts";
import { BASE, BoardError, call, enc, findProject, projectDirs, rememberProject } from "./connection.ts";
import { INSTRUCTIONS } from "./instructions.ts";

const { values } = parseArgs({ options: { project: { type: "string" }, board: { type: "string" }, title: { type: "string" } } });
const cwd = resolve(values.project ?? process.cwd());
if (!existsSync(cwd)) throw new BoardError(`No folder ${cwd}.`);

const known = findProject(cwd);
// A new project is named at its git checkout's top, so every folder inside it shares the board.
const dir = known?.dir ?? projectDirs(cwd)[1] ?? cwd;
const title = values.title ?? basename(dir);
const wanted = values.board ?? known?.board ?? slug(title);

const { boards } = await call<{ boards: Board[] }>("GET", "/boards");
let board = boards.find((entry) => entry.id === wanted);
let created = false;
if (!board) {
  board = (await call<{ board: Board }>("POST", "/boards", { id: wanted, title })).board;
  created = true;
}
if (known?.board !== board.id) {
  mkdirSync(join(dir, ".boardchief"), { recursive: true });
  writeFileSync(join(dir, ".boardchief", "project.json"), `${JSON.stringify({ board: board.id }, null, 2)}\n`);
}

// The computer runs the board's conversations in this folder (connector/main.ts).
rememberProject(board.id, dir);

console.log([
  `${created ? "Created" : "Connected"} the board “${board.title}” (${board.id}) for ${dir}: ${BASE}/b/${enc(board.id)}`,
  "The boardchief_* tools are available in this folder now; if they are not listed, the agent must be restarted.",
  "",
  INSTRUCTIONS,
].join("\n"));

function slug(text: string) {
  const id = text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/gu, "-").replace(/^-|-$/gu, "");
  if (!id) throw new BoardError(`Cannot make a board id from “${text}”: pass --board <id>.`);
  return id;
}
