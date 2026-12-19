// Claude Code's hooks for BoardChief (installed by src/agent/install.ts). Claude Code passes the event
// as JSON on stdin. In a project with a board:
//   SessionStart        prints a short orientation (Claude Code adds stdout to the session's context)
//                       and starts uploading the project's conversations
//   UserPromptSubmit, PostToolUse, Stop, SessionEnd
//                       upload the conversation so far, in the background (the board shows it live)
// In any other folder it does nothing.
import { readFileSync } from "node:fs";
import type { Card } from "../core/model.ts";
import { BASE, call, enc, findProject } from "./connection.ts";
import { lastFailure, syncInBackground } from "./sync.ts";

const event = (() => {
  const raw = readFileSync(0, "utf8").trim();
  return (raw ? JSON.parse(raw) : {}) as { hook_event_name?: string; cwd?: string };
})();

const cwd = event.cwd ?? process.cwd();
const project = findProject(cwd);
if (project) {
  syncInBackground(project.dir);
  if (event.hook_event_name === "SessionStart") process.stdout.write(`${await orientation(project.board)}\n`);
}

async function orientation(board: string): Promise<string> {
  const lines = [`This project plans its work on the BoardChief board \`${board}\` (${BASE}/b/${enc(board)}): use the boardchief_* tools, and read a card before working on it.`];
  try {
    const { cards } = await Promise.race([
      call<{ cards: Card[] }>("GET", `/boards/${enc(board)}`),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the board did not answer in 3 s")), 3_000)),
    ]);
    const answered = cards.filter((card) => card.review?.waitingOn === "agent");
    if (answered.length) lines.push(`The owner answered on ${answered.map((card) => `“${card.title}” (boardchief:${board}/${card.id}, ${card.status === "todo" ? "sent back to Todo" : "in Review"})`).join("; ")}: read each with boardchief_get_card before working on it.`);
  } catch (failure) {
    lines.push(`BoardChief could not read the board: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  const failed = lastFailure(cwd);
  if (failed) lines.push(failed);
  return lines.join("\n");
}
