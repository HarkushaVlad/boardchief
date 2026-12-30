// Shared BoardChief session orientation and owner-answer notifications, used by both
// plugin/hook.ts (Claude Code, Codex, Antigravity) and plugin/server.ts (OpenCode).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card } from "../src/core/model.ts";
import { BASE, call, currentBranch, enc } from "./connection.ts";
import { lastFailure } from "./sync.ts";

const FILES = join(import.meta.dirname, "files.ts");

/** The board's cards and Unsorted count, or a failure after 3 s: a hook must not hold the agent up. */
function readBoard(board: string, sessionId?: string) {
  const query = sessionId ? `?session=${enc(sessionId)}` : "";
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    call<{ cards: Card[]; unsorted: number; sessionCards?: string[] }>("GET", `/boards/${enc(board)}${query}`),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("the board did not answer in 3 s")), 3_000);
      timer.unref();
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Cards that belong to this chat: ones this session worked with, or linked to the current git branch. */
function ownCardIds(cards: Card[], sessionCards: string[] | undefined, branch: string | null): Set<string> {
  const own = new Set(sessionCards ?? []);
  if (branch) for (const card of cards) if (card.branch === branch) own.add(card.id);
  return own;
}

/** When a session last heard of each card's owner turns: the newest turn it was told about. */
function seenPath(sessionId?: string) {
  return join(tmpdir(), "boardchief", "seen", `${(sessionId ?? "none").replace(/[^A-Za-z0-9_-]/gu, "")}.json`);
}

function readSeen(sessionId?: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(seenPath(sessionId), "utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeSeen(seen: Record<string, string>, sessionId?: string) {
  const path = seenPath(sessionId);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, JSON.stringify(seen));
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

export async function ownerNews(board: string, cwd: string, sessionId?: string): Promise<string | null> {
  const seen = readSeen(sessionId);
  const { cards, sessionCards } = await readBoard(board, sessionId);
  const own = ownCardIds(cards, sessionCards, currentBranch(cwd));
  const all = unseen(cards, seen);
  // Once a session belongs to specific card(s) or a card's branch, only report answers for those cards.
  const found = own.size ? all.filter(({ card }) => own.has(card.id)) : all;
  if (!found.length) return null;
  for (const { card, turn } of found) seen[card.id] = turn.at;
  writeSeen(seen, sessionId);
  return `The owner answered on the board since your last turn: ${found.map(({ card }) => `“${card.title}” (boardchief:${board}/${card.id})`).join("; ")}. Read each with boardchief_get_card if it is yours to act on.`;
}

export async function orientation(board: string, cwd: string, sessionId?: string): Promise<string> {
  const lines = [`This project plans its work on the BoardChief board \`${board}\` (${BASE}/b/${enc(board)}): use the boardchief_* tools, and read a card before working on it.`];
  try {
    const { cards, unsorted, sessionCards } = await readBoard(board, sessionId);
    const branch = currentBranch(cwd);
    const own = ownCardIds(cards, sessionCards, branch);
    const onBranch = branch ? cards.filter((card) => card.branch === branch && card.status !== "done" && card.status !== "archived") : [];
    const answeredAll = cards.filter((card) => card.review?.waitingOn === "agent");
    // In a branch/session that already owns specific cards, don't pull in unrelated threads' reviews.
    const answered = own.size ? answeredAll.filter((card) => own.has(card.id)) : answeredAll;
    // What the orientation tells is heard: the first prompt does not repeat it.
    const seen = readSeen(sessionId);
    for (const { card, turn } of unseen(cards, seen)) if (!own.size || own.has(card.id)) seen[card.id] = turn.at;
    writeSeen(seen, sessionId);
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
