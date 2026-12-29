// The hooks of the BoardChief plugin for Claude Code and Codex (plugin/hooks/hooks.json) and for
// Antigravity (plugin/hooks.json). The agent passes the event as JSON on stdin. In a project with a board:
//   SessionStart        prints a short orientation (stdout joins the session's context)
//                       and starts uploading the project's conversations
//   UserPromptSubmit    also tells the session what the owner answered on the board since it last
//                       heard (stdout joins the context), so answers given on a card reach a
//                       conversation still going on
//   UserPromptSubmit, PostToolUse, Stop, SessionEnd
//                       upload the conversation so far, in the background (the board shows it live)
// Antigravity has no event for a prompt: PreInvocation, before each call to the model, is one when it is
// the turn's first. It reads JSON from stdout, where the others read text.
// In any other folder it does nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../src/core/model.ts";
import { BASE, call, currentBranch, enc, findProject } from "./connection.ts";
import { lastFailure, syncInBackground } from "./sync.ts";

interface Input {
  // Claude Code and Codex
  hook_event_name?: string; session_id?: string;
  // Antigravity
  hookEventName?: string; conversationId?: string; rootConversationId?: string; invocationNum?: number;
  cwd?: string;
}

const input = (() => {
  const raw = readFileSync(0, "utf8").trim();
  return (raw ? JSON.parse(raw) : {}) as Input;
})();
const antigravity = input.hookEventName !== undefined;

const event = antigravity ? { name: antigravityEvent(input), session: input.conversationId } : { name: input.hook_event_name, session: input.session_id };

/** Antigravity's event by the others' names; its helper agents are told nothing, as in the others. */
function antigravityEvent({ hookEventName, conversationId, rootConversationId, invocationNum }: Input) {
  if (rootConversationId && rootConversationId !== conversationId) return "Helper";
  if (hookEventName === "PreInvocation") return invocationNum ? "PostToolUse" : "UserPromptSubmit";
  return hookEventName;
}

/** Answers the agent; `text` joins the session's context. */
function say(text: string | null) {
  if (!antigravity) process.stdout.write(text ? `${text}\n` : "");
  else if (input.hookEventName === "Stop") process.stdout.write('{"decision":""}\n');
  else process.stdout.write(`${JSON.stringify(text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {})}\n`);
}

const FILES = join(import.meta.dirname, "files.ts");

/** The board's cards and Unsorted count, or a failure after 3 s: a hook must not hold the agent up. */
function readBoard(board: string) {
  const query = event.session ? `?session=${enc(event.session)}` : "";
  return Promise.race([
    call<{ cards: Card[]; unsorted: number; sessionCards?: string[] }>("GET", `/boards/${enc(board)}${query}`),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("the board did not answer in 3 s")), 3_000)),
  ]);
}

/** Cards that belong to this chat: ones this session worked with, or linked to the current git branch. */
function ownCardIds(cards: Card[], sessionCards: string[] | undefined, branch: string | null): Set<string> {
  const own = new Set(sessionCards ?? []);
  if (branch) for (const card of cards) if (card.branch === branch) own.add(card.id);
  return own;
}

/** When this session last heard of each card's owner turns: the newest turn it was told about. */
const seenFile = join(tmpdir(), "boardchief", "seen", `${(event.session ?? "none").replace(/[^A-Za-z0-9_-]/gu, "")}.json`);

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
  const { cards, sessionCards } = await readBoard(board);
  const own = ownCardIds(cards, sessionCards, currentBranch(cwd));
  const all = unseen(cards, seen);
  // Once a session belongs to specific card(s) or a card's branch, only report answers for those cards.
  const found = own.size ? all.filter(({ card }) => own.has(card.id)) : all;
  if (!found.length) return null;
  for (const { card, turn } of found) seen[card.id] = turn.at;
  writeSeen(seen);
  return `The owner answered on the board since your last turn: ${found.map(({ card }) => `“${card.title}” (boardchief:${board}/${card.id})`).join("; ")}. Read each with boardchief_get_card if it is yours to act on.`;
}

async function orientation(board: string): Promise<string> {
  const lines = [`This project plans its work on the BoardChief board \`${board}\` (${BASE}/b/${enc(board)}): use the boardchief_* tools, and read a card before working on it.`];
  try {
    const { cards, unsorted, sessionCards } = await readBoard(board);
    const branch = currentBranch(cwd);
    const own = ownCardIds(cards, sessionCards, branch);
    const onBranch = branch ? cards.filter((card) => card.branch === branch && card.status !== "done" && card.status !== "archived") : [];
    const answeredAll = cards.filter((card) => card.review?.waitingOn === "agent");
    // In a branch/session that already owns specific cards, don't pull in unrelated threads' reviews.
    const answered = own.size ? answeredAll.filter((card) => own.has(card.id)) : answeredAll;
    // What the orientation tells is heard: the first prompt does not repeat it.
    const seen = readSeen();
    for (const { card, turn } of unseen(cards, seen)) if (!own.size || own.has(card.id)) seen[card.id] = turn.at;
    writeSeen(seen);
    if (onBranch.length) lines.push(`Current branch \`${branch}\` is linked to ${onBranch.map((card) => `“${card.title}” (boardchief:${board}/${card.id}, ${card.status})`).join("; ")}: read ${onBranch.length === 1 ? "it" : "each"} with boardchief_get_card before working.`);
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
const cwd = input.cwd ?? process.cwd();
const project = findProject(cwd);
if (project) syncInBackground(project.dir);
if (project && event.name === "SessionStart") say(await orientation(project.board));
else if (project && event.name === "UserPromptSubmit") say(await ownerNews(project.board).catch(() => null));
else say(null);
