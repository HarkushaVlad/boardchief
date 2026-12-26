// The hooks of the BoardChief plugin (plugin/hooks/hooks.json), for Claude Code and Codex. The agent
// passes the event as JSON on stdin. In a project with a board:
//   SessionStart        prints a short orientation (stdout joins the session's context)
//                       and starts uploading the project's conversations
//   UserPromptSubmit    also tells the session what the owner answered on the board since it last
//                       heard (stdout joins the context), so answers given on a card reach a
//                       conversation still going on
//   UserPromptSubmit, PostToolUse, Stop, SessionEnd
//                       upload the conversation so far, in the background (the board shows it live)
// In any other folder it does nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../src/core/model.ts";
import { BASE, call, enc, findProject } from "./connection.ts";
import { lastFailure, syncInBackground } from "./sync.ts";

const event = (() => {
  const raw = readFileSync(0, "utf8").trim();
  return (raw ? JSON.parse(raw) : {}) as { hook_event_name?: string; cwd?: string; session_id?: string };
})();

const FILES = join(import.meta.dirname, "files.ts");

/** The board's cards and Unsorted count, or a failure after 3 s: a hook must not hold the agent up. */
function readBoard(board: string) {
  return Promise.race([
    call<{ cards: Card[]; unsorted: number }>("GET", `/boards/${enc(board)}`),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the board did not answer in 3 s")), 3_000)),
  ]);
}

/** When this session last heard of each card's owner turns: the newest turn it was told about. */
const seenFile = join(tmpdir(), "boardchief", "seen", `${(event.session_id ?? "none").replace(/[^A-Za-z0-9_-]/gu, "")}.json`);

function readSeen(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(seenFile, "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeSeen(seen: Record<string, string>) {
  mkdirSync(join(seenFile, ".."), { recursive: true });
  writeFileSync(seenFile, JSON.stringify(seen));
}

/**
 * Cards the owner answered and that wait on an agent, with the owner's last turn, where the session
 * has not heard of it and it was given on the board (not relayed from a chat).
 */
function unseen(cards: Card[], seen: Record<string, string>) {
  return cards.flatMap((card) => {
    if (card.review?.waitingOn !== "agent") return [];
    const turn = card.review.thread.findLast((entry) => entry.by === "owner");
    return turn && !turn.inChat && turn.at > (seen[card.id] ?? "") ? [{ card, turn }] : [];
  });
}

async function ownerNews(board: string): Promise<string | null> {
  const seen = readSeen();
  const found = unseen((await readBoard(board)).cards, seen);
  if (!found.length) return null;
  for (const { card, turn } of found) seen[card.id] = turn.at;
  writeSeen(seen);
  return `The owner answered on the board since your last turn: ${found.map(({ card }) => `“${card.title}” (boardchief:${board}/${card.id})`).join("; ")}. Read each with boardchief_get_card if it is yours to act on.`;
}

async function orientation(board: string): Promise<string> {
  const lines = [`This project plans its work on the BoardChief board \`${board}\` (${BASE}/b/${enc(board)}): use the boardchief_* tools, and read a card before working on it.`];
  try {
    const { cards, unsorted } = await readBoard(board);
    // What the orientation tells is heard: the first prompt does not repeat it.
    const seen = readSeen();
    for (const { card, turn } of unseen(cards, seen)) seen[card.id] = turn.at;
    writeSeen(seen);
    const answered = cards.filter((card) => card.review?.waitingOn === "agent");
    if (unsorted) lines.push(`Unsorted on the board holds ${unsorted} ${unsorted === 1 ? "note" : "notes"} to sort into cards: sort them (boardchief_unsorted) when the owner asks.`);
    if (answered.length) lines.push(`The owner answered on ${answered.map((card) => `“${card.title}” (boardchief:${board}/${card.id}, ${card.status === "todo" ? "sent back to Todo" : "in Review"})`).join("; ")}: read each with boardchief_get_card before working on it.`);
  } catch (failure) {
    lines.push(`BoardChief could not read the board: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  lines.push(`Files: \`node ${JSON.stringify(FILES)} attach ${board} <path>...\` uploads files from this computer and prints the ids to pass as media; \`node ${JSON.stringify(FILES)} get ${board} <id>\` saves one the owner attached and prints its path.`);
  const failed = lastFailure(cwd);
  if (failed) lines.push(failed);
  return lines.join("\n");
}

// Last: everything above must be defined before the top-level awaits run.
const cwd = event.cwd ?? process.cwd();
const project = findProject(cwd);
if (project) {
  syncInBackground(project.dir);
  if (event.hook_event_name === "SessionStart") process.stdout.write(`${await orientation(project.board)}\n`);
  if (event.hook_event_name === "UserPromptSubmit") {
    const news = await ownerNews(project.board).catch(() => null);
    if (news) process.stdout.write(`${news}\n`);
  }
}
