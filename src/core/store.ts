// Every read and write of boards, cards and decisions. Each write is one transaction and leaves
// one event, so the board's history says who changed what.
import { randomBytes } from "node:crypto";
import { transaction, type Db } from "./db.ts";
import {
  CARD_COLORS,
  CARD_TYPES,
  isCardColor,
  isCardType,
  isStatus,
  type Actor,
  type Board,
  type BoardEvent,
  type Card,
  type CardColor,
  type CardType,
  type CardWithDecisions,
  type Decision,
  type UnsortedNote,
  type Media,
  type Review,
  type Status,
} from "./model.ts";
import { rankBetween, spreadRanks } from "./rank.ts";

import { NotFoundError, InvalidError } from "./store-errors.ts";
import { ask, respond, type AskInput, type RespondInput } from "./review.ts";

export { NotFoundError, InvalidError };

const MAX_TITLE = 200;
const MAX_BRANCH = 200;
const MAX_TEXT = 4000;
const MAX_DECISION = 1200;

type Row = Record<string, unknown>;

function now() {
  return new Date().toISOString();
}

function text(value: unknown, field: string, max = MAX_TEXT): string {
  if (typeof value !== "string") throw new InvalidError(`${field} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new InvalidError(`${field} is too long: keep it under ${max} characters.`);
  return trimmed;
}

function optionalText(value: unknown, field: string, max = MAX_TEXT): string | null {
  if (value === null) return null;
  return text(value, field, max) || null;
}

/**
 * The card's own parts are read at a glance, so they stay short: a part that runs long is refused
 * with what to do, and the rest goes in details.
 */
export const BRIEF_LIMITS = { goal: 240, statusNote: 200, nextStep: 160, doneWhenLines: 6, doneWhenLine: 120 } as const;
const LONGER = "Put commits, test counts, file paths and the story of the work in details.";

function briefText(value: unknown, field: "goal" | "statusNote" | "nextStep"): string | null {
  const clean = optionalText(value, field);
  const max = BRIEF_LIMITS[field];
  if (clean && clean.length > max) throw new InvalidError(`${field} is ${clean.length} characters; the card shows at most ${max}: ${field === "goal" ? "one sentence on what it is for" : field === "statusNote" ? "one or two plain sentences on where it stands" : "one short action"}. ${LONGER}`);
  return clean;
}

function doneWhenLines(lines: unknown): string[] {
  const clean = cleanLines(lines, "doneWhen");
  if (clean.length > BRIEF_LIMITS.doneWhenLines) throw new InvalidError(`doneWhen has ${clean.length} lines; at most ${BRIEF_LIMITS.doneWhenLines}, the checks that decide the card is done. ${LONGER}`);
  const long = clean.find((line) => line.length > BRIEF_LIMITS.doneWhenLine);
  if (long) throw new InvalidError(`A doneWhen line is ${long.length} characters; at most ${BRIEF_LIMITS.doneWhenLine}, one check each: “${long.slice(0, 60)}…”`);
  return clean;
}

/** Lines with list markers, blanks and repeats removed. */
export function cleanLines(lines: unknown, field: string): string[] {
  if (!Array.isArray(lines)) throw new InvalidError(`${field} must be a list.`);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of lines) {
    const clean = text(line, field, 600).replace(/^(?:[-*+]|\d+[.)])\s+/u, "").trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

/** Retired actor tags that are no longer stored on cards. */
const RETIRED_TAGS = new Set(["owner", "agent"]);

function cleanTags(tags: unknown): string[] {
  return cleanLines(tags, "tags").filter((tag) => !RETIRED_TAGS.has(tag.toLowerCase()));
}

function cleanColor(value: unknown): CardColor | null {
  if (value === null || value === undefined || value === "") return null;
  const normalized = text(value, "color", 20).toLowerCase();
  if (!isCardColor(normalized)) throw new InvalidError(`Unknown color “${normalized}”. Use one of: ${CARD_COLORS.join(", ")}.`);
  return normalized;
}

function cleanType(value: unknown): CardType | null {
  if (value === null || value === undefined || value === "") return null;
  const normalized = text(value, "type", 20).toLowerCase();
  if (!isCardType(normalized)) throw new InvalidError(`Unknown card type “${normalized}”. Use one of: ${CARD_TYPES.join(", ")}.`);
  return normalized;
}

function cleanCommits(commits: unknown): string[] {
  if (!Array.isArray(commits)) throw new InvalidError("commits must be a list.");
  const seen = new Set<string>();
  const result: string[] = [];
  for (const commit of commits) {
    const hash = text(commit, "commits", 40).toLowerCase();
    if (!/^[0-9a-f]{7,40}$/u.test(hash)) throw new InvalidError(`${String(commit)} is not a commit hash.`);
    if (!seen.has(hash)) {
      seen.add(hash);
      result.push(hash);
    }
  }
  return result;
}

/** A board's id from its title: Latin letters and digits only, so links stay readable; "" when it has none. */
export function slugify(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64)
    .replace(/-+$/u, "");
}

function boardFromRow(row: Row): Board {
  return { id: row.id as string, title: row.title as string, createdAt: row.created_at as string, updatedAt: row.updated_at as string };
}

function cardFromRow(row: Row): Card {
  return {
    id: row.id as string,
    boardId: row.board_id as string,
    title: row.title as string,
    status: row.status as Status,
    rank: row.rank as string,
    goal: (row.goal as string | null) ?? null,
    doneWhen: JSON.parse(row.done_when as string) as string[],
    statusNote: (row.status_note as string | null) ?? null,
    nextStep: (row.next_step as string | null) ?? null,
    details: row.details as string,
    media: JSON.parse((row.media as string | null) ?? "[]") as Media[],
    tags: JSON.parse(row.tags as string) as string[],
    type: isCardType(row.type) ? row.type : null,
    color: isCardColor(row.color) ? row.color : null,
    blockedBy: (row.blocked_by as string | null) ?? null,
    branch: (row.branch as string | null) ?? null,
    commits: JSON.parse((row.commits as string | null) ?? "[]") as string[],
    review: row.review ? JSON.parse(row.review as string) as Review : null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    completedAt: (row.completed_at as string | null) ?? null,
  };
}

function decisionFromRow(row: Row): Decision {
  return {
    id: row.id as string,
    cardId: row.card_id as string,
    at: row.at as string,
    by: row.by as Actor,
    text: row.text as string,
    rejected: (row.rejected as string | null) ?? null,
    commits: JSON.parse(row.commits as string) as string[],
    agent: (row.agent as string | null) ?? null,
  };
}

export class Store {
  readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------- Boards ----------

  listBoards(): Board[] {
    return this.db.prepare("SELECT * FROM boards ORDER BY updated_at DESC").all().map((row) => boardFromRow(row as Row));
  }

  /** How many cards wait on the owner on each board: in Review, the review waiting on them. */
  waitingOnOwner(): Record<string, number> {
    const rows = this.db.prepare("SELECT board_id, count(*) AS n FROM cards WHERE status = 'review' AND json_extract(review, '$.waitingOn') = 'owner' GROUP BY board_id").all() as Array<{ board_id: string; n: number }>;
    return Object.fromEntries(rows.map((row) => [row.board_id, row.n]));
  }

  board(id: string): Board {
    const row = this.db.prepare("SELECT * FROM boards WHERE id = ?").get(id);
    if (!row) throw new NotFoundError(`No board ${id}.`);
    return boardFromRow(row as Row);
  }

  createBoard(input: { id?: string; title: string }, actor: Actor = "owner"): Board {
    const title = text(input.title, "title", MAX_TITLE);
    if (!title) throw new InvalidError("A board needs a title.");
    const id = slugify(input.id ?? title) || (input.id ? "" : `b-${randomBytes(3).toString("hex")}`);
    if (!id) throw new InvalidError(`${input.id} is not a board id: use Latin letters, digits and dashes.`);
    if (this.db.prepare("SELECT 1 FROM boards WHERE id = ?").get(id)) throw new InvalidError(`A board ${id} already exists.`);
    if (this.currentBoardId(id) !== id) throw new InvalidError(`${id} is the former id of the board ${this.currentBoardId(id)}.`);
    const at = now();
    return transaction(this.db, () => {
      this.db.prepare("INSERT INTO boards (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, title, at, at);
      this.event(id, null, actor, "board.create", `Created the board ${title}`);
      return this.board(id);
    });
  }

  /** The id a board goes by now, for an id it may have had before a rename. */
  currentBoardId(id: string): string {
    const row = this.db.prepare("SELECT board_id FROM former_board_ids WHERE id = ?").get(id) as { board_id: string } | undefined;
    return row?.board_id ?? id;
  }

  /**
   * Gives a board another id. Its cards, decisions, history and Unsorted go with it, and references
   * to it in any card's text name the new id. Dates stay: nothing about the work changed. The old id
   * is kept as a former one. `files` moves what is kept outside the database; if it fails, nothing changes.
   */
  renameBoard(from: string, to: string, files: () => void = () => {}, actor: Actor = "owner"): Board {
    this.board(from);
    if (!to || to !== slugify(to)) throw new InvalidError(`${to} is not a board id: use Latin letters, digits and dashes.`);
    if (this.db.prepare("SELECT 1 FROM boards WHERE id = ?").get(to)) throw new InvalidError(`A board ${to} already exists.`);
    const former = this.currentBoardId(to);
    if (former !== to && former !== from) throw new InvalidError(`${to} is the former id of the board ${former}.`);
    return transaction(this.db, () => {
      this.db.exec("PRAGMA defer_foreign_keys = ON");
      this.db.prepare("UPDATE boards SET id = ? WHERE id = ?").run(to, from);
      for (const table of ["cards", "decisions", "events", "unsorted", "former_board_ids"]) this.db.prepare(`UPDATE ${table} SET board_id = ? WHERE board_id = ?`).run(to, from);
      this.db.prepare("DELETE FROM former_board_ids WHERE id = ?").run(to);
      this.db.prepare("INSERT INTO former_board_ids (id, board_id) VALUES (?, ?)").run(from, to);
      const references = { cards: ["goal", "done_when", "status_note", "next_step", "details", "review"], decisions: ["text", "rejected"], unsorted: ["text"] };
      for (const [table, columns] of Object.entries(references)) {
        for (const column of columns) this.db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?)`).run(`boardchief:${from}/`, `boardchief:${to}/`, `boardchief:${from}/`);
      }
      this.event(to, null, actor, "board.rename", `Renamed the board ${from} to ${to}`);
      files();
      return this.board(to);
    });
  }

  // ---------- Cards ----------

  cards(boardId: string): Card[] {
    this.board(boardId);
    return this.db.prepare("SELECT * FROM cards WHERE board_id = ? ORDER BY status, rank").all(boardId).map((row) => cardFromRow(row as Row));
  }

  card(boardId: string, id: string): CardWithDecisions {
    const row = this.db.prepare("SELECT * FROM cards WHERE board_id = ? AND id = ?").get(boardId, id);
    if (!row) throw new NotFoundError(`No card ${id} on ${boardId}.`);
    return { ...cardFromRow(row as Row), decisions: this.decisions(boardId, id) };
  }

  /** A decision found by its id alone, with where it sits: ids are unique across boards. */
  findDecision(decisionId: string): { boardId: string; cardId: string; decision: Decision } {
    const row = this.db.prepare("SELECT board_id, card_id FROM decisions WHERE id = ?").get(decisionId) as { board_id: string; card_id: string } | undefined;
    if (!row) throw new NotFoundError(`No decision ${decisionId}.`);
    return { boardId: row.board_id, cardId: row.card_id, decision: this.decisions(row.board_id, row.card_id).find((entry) => entry.id === decisionId)! };
  }

  decisions(boardId: string, cardId?: string): Decision[] {
    const rows = cardId
      ? this.db.prepare("SELECT * FROM decisions WHERE board_id = ? AND card_id = ? ORDER BY at, id").all(boardId, cardId)
      : this.db.prepare("SELECT * FROM decisions WHERE board_id = ? ORDER BY at, id").all(boardId);
    return rows.map((row) => decisionFromRow(row as Row));
  }

  /** The id a card goes by now, for one it may have had before (from its title, in any alphabet). */
  currentCardId(boardId: string, id: string): string {
    const row = this.db.prepare("SELECT card_id FROM former_card_ids WHERE board_id = ? AND id = ?").get(boardId, id) as { card_id: string } | undefined;
    return row?.card_id ?? id;
  }

  /** Short, and unique across boards, so a card keeps its id when it moves to another. */
  private newCardId(): string {
    const taken = this.db.prepare("SELECT 1 FROM cards WHERE id = ?");
    for (;;) {
      const id = `c-${randomBytes(3).toString("hex")}`;
      if (!taken.get(id)) return id;
    }
  }

  /** Ranks of a column in order, for placing a card at the top, the bottom or between two. */
  private columnRanks(boardId: string, status: Status, exceptId?: string): Array<{ id: string; rank: string }> {
    return this.db
      .prepare("SELECT id, rank FROM cards WHERE board_id = ? AND status = ? ORDER BY rank")
      .all(boardId, status)
      .map((row) => ({ id: (row as Row).id as string, rank: (row as Row).rank as string }))
      .filter((row) => row.id !== exceptId);
  }

  private rankFor(boardId: string, status: Status, place: { position?: "top" | "bottom"; afterId?: string | null }, exceptId?: string): string {
    const column = this.columnRanks(boardId, status, exceptId);
    if (place.afterId !== undefined) {
      if (place.afterId === null) return rankBetween(null, column[0]?.rank ?? null);
      const index = column.findIndex((row) => row.id === place.afterId);
      if (index < 0) throw new InvalidError(`${place.afterId} is not in ${status}.`);
      return rankBetween(column[index]!.rank, column[index + 1]?.rank ?? null);
    }
    return place.position === "bottom"
      ? rankBetween(column.at(-1)?.rank ?? null, null)
      : rankBetween(null, column[0]?.rank ?? null);
  }

  createCard(boardId: string, input: {
    title: string;
    status?: Status;
    position?: "top" | "bottom";
    goal?: string | null;
    doneWhen?: string[];
    statusNote?: string | null;
    nextStep?: string | null;
    details?: string;
    media?: Media[];
    tags?: string[];
    type?: string | null;
    color?: string | null;
    branch?: string | null;
    commits?: string[];
  }, actor: Actor = "owner"): Card {
    this.board(boardId);
    const title = text(input.title, "title", MAX_TITLE);
    if (!title) throw new InvalidError("A card needs a title.");
    const status = input.status ?? "backlog";
    if (!isStatus(status)) throw new InvalidError(`Unknown status ${String(status)}.`);
    const at = now();
    return transaction(this.db, () => {
      const id = this.newCardId();
      this.db.prepare(`INSERT INTO cards
        (board_id, id, title, status, rank, goal, done_when, status_note, next_step, details, media, tags, type, color, branch, commits, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        boardId, id, title, status,
        this.rankFor(boardId, status, { position: input.position ?? "top" }),
        input.goal === undefined ? null : briefText(input.goal, "goal"),
        JSON.stringify(input.doneWhen ? doneWhenLines(input.doneWhen) : []),
        input.statusNote === undefined ? null : briefText(input.statusNote, "statusNote"),
        input.nextStep === undefined ? null : briefText(input.nextStep, "nextStep"),
        input.details === undefined ? "" : text(input.details, "details", 1_000_000),
        JSON.stringify(input.media ?? []),
        JSON.stringify(input.tags ? cleanTags(input.tags) : []),
        input.type === undefined ? null : cleanType(input.type),
        input.color === undefined ? null : cleanColor(input.color),
        input.branch === undefined ? null : optionalText(input.branch, "branch", MAX_BRANCH),
        JSON.stringify(input.commits ? cleanCommits(input.commits) : []),
        at, at, status === "done" ? at : null,
      );
      this.event(boardId, id, actor, "card.create", `Created ${title}`);
      this.touchBoard(boardId, at);
      return this.card(boardId, id);
    });
  }

  updateCard(boardId: string, id: string, patch: {
    title?: string;
    goal?: string | null;
    doneWhen?: string[];
    statusNote?: string | null;
    nextStep?: string | null;
    details?: string;
    media?: Media[];
    tags?: string[];
    type?: string | null;
    color?: string | null;
    blockedBy?: string | null;
    branch?: string | null;
    commits?: string[];
  }, actor: Actor = "owner"): Card {
    const card = this.card(boardId, id);
    const changes: Record<string, unknown> = {};
    if (patch.title !== undefined) {
      const title = text(patch.title, "title", MAX_TITLE);
      if (!title) throw new InvalidError("A card needs a title.");
      changes.title = title;
    }
    if (patch.goal !== undefined) changes.goal = briefText(patch.goal, "goal");
    if (patch.doneWhen !== undefined) changes.done_when = JSON.stringify(doneWhenLines(patch.doneWhen));
    if (patch.statusNote !== undefined) changes.status_note = briefText(patch.statusNote, "statusNote");
    if (patch.nextStep !== undefined) changes.next_step = briefText(patch.nextStep, "nextStep");
    if (patch.details !== undefined) changes.details = text(patch.details, "details", 1_000_000);
    if (patch.media !== undefined) changes.media = JSON.stringify(patch.media);
    if (patch.tags !== undefined) changes.tags = JSON.stringify(cleanTags(patch.tags));
    if (patch.type !== undefined) changes.type = cleanType(patch.type);
    if (patch.color !== undefined) changes.color = cleanColor(patch.color);
    if (patch.blockedBy !== undefined) {
      changes.blocked_by = patch.blockedBy === null ? null : this.card(boardId, this.currentCardId(boardId, patch.blockedBy)).id;
    }
    if (patch.branch !== undefined) changes.branch = optionalText(patch.branch, "branch", MAX_BRANCH);
    if (patch.commits !== undefined) changes.commits = JSON.stringify(cleanCommits(patch.commits));
    const fields = Object.keys(changes);
    if (!fields.length) return card;
    const at = now();
    return transaction(this.db, () => {
      this.db.prepare(`UPDATE cards SET ${fields.map((field) => `${field} = ?`).join(", ")}, updated_at = ? WHERE board_id = ? AND id = ?`)
        .run(...(Object.values(changes) as Array<string | null>), at, boardId, id);
      this.event(boardId, id, actor, "card.update", `Changed ${fields.map((field) => field.replace("_", " ")).join(", ")} of ${card.title}`);
      this.touchBoard(boardId, at);
      return this.card(boardId, id);
    });
  }

  /** Moves a card to a column, at the top or after a given card (null = first). */
  moveCard(boardId: string, id: string, to: { status: Status; afterId?: string | null; position?: "top" | "bottom"; branch?: string | null }, actor: Actor = "owner"): Card {
    const card = this.card(boardId, id);
    if (!isStatus(to.status)) throw new InvalidError(`Unknown status ${String(to.status)}.`);
    // Only the owner closes work: an agent asks in Review and the owner marks it done.
    if (actor === "agent" && to.status === "done" && card.status !== "done") throw new InvalidError("Only the owner marks a card done. Ask the owner to review it instead (ask_owner).");
    if (to.afterId === id) return card;
    const branch = to.branch === undefined ? card.branch : optionalText(to.branch, "branch", MAX_BRANCH);
    const at = now();
    return transaction(this.db, () => {
      const place = to.afterId !== undefined ? { afterId: to.afterId && this.currentCardId(boardId, to.afterId) } : { position: to.position ?? "top" };
      const rank = this.rankFor(boardId, to.status, place, id);
      const completedAt = to.status === "done" ? card.completedAt ?? at : to.status === "archived" ? card.completedAt : null;
      this.db.prepare("UPDATE cards SET status = ?, rank = ?, branch = ?, completed_at = ?, updated_at = ? WHERE board_id = ? AND id = ?")
        .run(to.status, rank, branch, completedAt, at, boardId, id);
      if (to.status !== card.status) this.event(boardId, id, actor, "card.move", `Moved ${card.title} to ${to.status}`);
      if (branch !== card.branch) this.event(boardId, id, actor, "card.update", `Changed branch of ${card.title}`);
      this.touchBoard(boardId, at);
      return this.card(boardId, id);
    });
  }

  /**
   * Sets a column's manual order to the one given: every card of the column, once each. The owner
   * drags in a column shown in another sort; what they see becomes the order.
   */
  orderColumn(boardId: string, status: Status, ids: string[], actor: Actor = "owner"): void {
    if (!isStatus(status)) throw new InvalidError(`Unknown status ${String(status)}.`);
    const column = this.columnRanks(boardId, status).map((entry) => entry.id);
    if (ids.length !== column.length || new Set(ids).size !== ids.length || !ids.every((id) => column.includes(id))) {
      throw new InvalidError(`Give every card of ${status} once, in the new order.`);
    }
    const ranks = spreadRanks(ids.length);
    const at = now();
    transaction(this.db, () => {
      const update = this.db.prepare("UPDATE cards SET rank = ? WHERE board_id = ? AND id = ?");
      ids.forEach((id, index) => update.run(ranks[index]!, boardId, id));
      this.event(boardId, null, actor, "column.order", `Reordered ${status}`);
      this.touchBoard(boardId, at);
    });
  }

  deleteCard(boardId: string, id: string, actor: Actor = "owner"): void {
    const card = this.card(boardId, id);
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM cards WHERE board_id = ? AND id = ?").run(boardId, id);
      this.event(boardId, id, actor, "card.delete", `Deleted ${card.title}`);
      this.touchBoard(boardId, now());
    });
  }

  // ---------- Decisions ----------

  recordDecision(boardId: string, cardId: string, input: {
    decisionId?: string;
    text?: string;
    rejected?: string | null;
    by?: Actor;
    commits?: string[];
    at?: string;
    agent?: string | null;
  }, actor: Actor = "owner"): Decision {
    const card = this.card(boardId, cardId);
    const existing = input.decisionId ? card.decisions.find((entry) => entry.id === input.decisionId) : undefined;
    if (input.decisionId && !existing) throw new NotFoundError(`No decision ${input.decisionId} on ${card.title}.`);
    const decisionText = input.text === undefined ? existing?.text : text(input.text, "text", MAX_DECISION);
    if (!decisionText) throw new InvalidError("Say what was decided and why.");
    const rejected = input.rejected === undefined ? existing?.rejected ?? null : optionalText(input.rejected, "rejected", 800);
    const commits = input.commits === undefined ? existing?.commits ?? [] : cleanCommits(input.commits);
    const by = input.by ?? existing?.by ?? actor;
    const at = existing?.at ?? input.at ?? now();
    const id = existing?.id ?? `d-${randomBytes(3).toString("hex")}`;
    const agent = existing ? existing.agent : by === "agent" ? input.agent ?? null : null;
    return transaction(this.db, () => {
      this.db.prepare(`INSERT INTO decisions (board_id, id, card_id, at, by, text, rejected, commits, agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (board_id, id) DO UPDATE SET text = excluded.text, rejected = excluded.rejected, by = excluded.by, commits = excluded.commits`)
        .run(boardId, id, cardId, at, by, decisionText, rejected, JSON.stringify(commits), agent);
      this.db.prepare("UPDATE cards SET updated_at = ? WHERE board_id = ? AND id = ?").run(now(), boardId, cardId);
      this.event(boardId, cardId, actor, existing ? "decision.edit" : "decision.add", `${existing ? "Edited" : "Recorded"} a decision on ${card.title}`);
      return this.decisions(boardId, cardId).find((entry) => entry.id === id)!;
    });
  }

  withdrawDecision(boardId: string, cardId: string, decisionId: string, actor: Actor = "owner"): void {
    const card = this.card(boardId, cardId);
    if (!card.decisions.some((entry) => entry.id === decisionId)) throw new NotFoundError(`No decision ${decisionId} on ${card.title}.`);
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM decisions WHERE board_id = ? AND id = ?").run(boardId, decisionId);
      this.event(boardId, cardId, actor, "decision.withdraw", `Withdrew a decision on ${card.title}`);
    });
  }

  // ---------- Unsorted ----------

  /** The board's Unsorted: notes still to sort, oldest first; with sorted, the sorted ones too. */
  unsorted(boardId: string, options: { sorted?: boolean } = {}): UnsortedNote[] {
    this.board(boardId);
    const rows = this.db.prepare(`SELECT * FROM unsorted WHERE board_id = ?${options.sorted ? "" : " AND sorted_at IS NULL"} ORDER BY created_at, id`).all(boardId) as Row[];
    return rows.map(unsortedNote);
  }

  unsortedCount(): Record<string, number> {
    const rows = this.db.prepare("SELECT board_id, count(*) AS n FROM unsorted WHERE sorted_at IS NULL GROUP BY board_id").all() as Array<{ board_id: string; n: number }>;
    return Object.fromEntries(rows.map((row) => [row.board_id, row.n]));
  }

  addUnsorted(boardId: string, input: { text: unknown; media?: Media[] | undefined }): UnsortedNote {
    this.board(boardId);
    const body = text(input.text ?? "", "text", 20_000);
    const media = input.media ?? [];
    if (!body && !media.length) throw new InvalidError("Write something or attach a picture.");
    const id = `n-${randomBytes(4).toString("hex")}`;
    const at = now();
    transaction(this.db, () => {
      this.db.prepare("INSERT INTO unsorted (board_id, id, text, media, created_at) VALUES (?, ?, ?, ?, ?)").run(boardId, id, body, JSON.stringify(media), at);
      this.event(boardId, null, "owner", "unsorted.add", "Added a note to Unsorted");
    });
    return this.unsortedNote(boardId, id);
  }

  /** The owner rewrites a note still to be sorted: its text and pictures. */
  editUnsorted(boardId: string, noteId: string, input: { text: unknown; media?: Media[] | undefined }): UnsortedNote {
    const note = this.unsortedNote(boardId, noteId);
    if (note.sortedAt) throw new InvalidError("This note is sorted already: change its cards instead.");
    const body = text(input.text ?? "", "text", 20_000);
    const media = input.media ?? note.media;
    if (!body && !media.length) throw new InvalidError("A note needs text or a picture: remove it instead.");
    transaction(this.db, () => {
      this.db.prepare("UPDATE unsorted SET text = ?, media = ? WHERE board_id = ? AND id = ?").run(body, JSON.stringify(media), boardId, noteId);
      this.event(boardId, null, "owner", "unsorted.edit", "Edited a note in Unsorted");
    });
    return this.unsortedNote(boardId, noteId);
  }

  /** An agent sorted notes into cards: they leave Unsorted, naming those cards. */
  markSorted(boardId: string, noteIds: string[], cardIds: string[]): UnsortedNote[] {
    if (!noteIds.length) throw new InvalidError("Name the notes you sorted.");
    const into = cardIds.map((cardId) => this.card(boardId, this.currentCardId(boardId, cardId)).id);
    const notes = noteIds.map((id) => this.unsortedNote(boardId, id));
    const at = now();
    transaction(this.db, () => {
      for (const note of notes) this.db.prepare("UPDATE unsorted SET sorted_at = ?, sorted_into = ? WHERE board_id = ? AND id = ?").run(at, JSON.stringify(into), boardId, note.id);
      this.event(boardId, null, "agent", "unsorted.sort", `Sorted ${notes.length} ${notes.length === 1 ? "note" : "notes"} into ${cardIds.length} ${cardIds.length === 1 ? "card" : "cards"}`);
    });
    return noteIds.map((id) => this.unsortedNote(boardId, id));
  }

  removeUnsorted(boardId: string, noteId: string): void {
    this.unsortedNote(boardId, noteId);
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM unsorted WHERE board_id = ? AND id = ?").run(boardId, noteId);
      this.event(boardId, null, "owner", "unsorted.remove", "Removed a note from Unsorted");
    });
  }

  private unsortedNote(boardId: string, id: string): UnsortedNote {
    const row = this.db.prepare("SELECT * FROM unsorted WHERE board_id = ? AND id = ?").get(boardId, id) as Row | undefined;
    if (!row) throw new NotFoundError(`No Unsorted note ${id} on ${boardId}.`);
    return unsortedNote(row);
  }

  // ---------- Between boards ----------

  /**
   * Moves cards to another board with their decisions and review, keeping ids, columns, order and
   * dates. A card that waits on a card that stays loses that link. History stays on the board where it happened.
   */
  transferCards(fromBoard: string, cardIds: string[], toBoard: string, actor: Actor = "owner"): Card[] {
    if (fromBoard === toBoard) throw new InvalidError("The cards are already on that board.");
    this.board(toBoard);
    const all = this.cards(fromBoard);
    const ids = new Set<string>();
    for (const id of cardIds) {
      const card = all.find((entry) => entry.id === id);
      if (!card) throw new NotFoundError(`No card ${id} on ${fromBoard}.`);
      ids.add(id);
    }
    const taken = this.cards(toBoard).filter((card) => ids.has(card.id)).map((card) => card.id);
    if (taken.length) throw new InvalidError(`${toBoard} already has cards with these ids: ${taken.join(", ")}.`);
    const at = now();
    return transaction(this.db, () => {
      this.db.exec("PRAGMA defer_foreign_keys = ON");
      for (const id of ids) {
        const card = all.find((entry) => entry.id === id)!;
        const blockedBy = card.blockedBy && ids.has(card.blockedBy) ? card.blockedBy : null;
        this.db.prepare("UPDATE cards SET board_id = ?, blocked_by = ?, updated_at = ? WHERE board_id = ? AND id = ?").run(toBoard, blockedBy, at, fromBoard, id);
        this.db.prepare("UPDATE decisions SET board_id = ? WHERE board_id = ? AND card_id = ?").run(toBoard, fromBoard, id);
      }
      // Cards that stay and waited on one that left lose that link.
      for (const card of all) {
        if (!ids.has(card.id) && card.blockedBy && ids.has(card.blockedBy)) this.db.prepare("UPDATE cards SET blocked_by = NULL WHERE board_id = ? AND id = ?").run(fromBoard, card.id);
      }
      const titles = [...ids].length;
      this.event(fromBoard, null, actor, "cards.transfer", `Moved ${titles} ${titles === 1 ? "card" : "cards"} to ${toBoard}`);
      this.event(toBoard, null, actor, "cards.transfer", `Brought ${titles} ${titles === 1 ? "card" : "cards"} from ${fromBoard}`);
      this.touchBoard(fromBoard, at);
      this.touchBoard(toBoard, at);
      return this.cards(toBoard).filter((card) => ids.has(card.id));
    });
  }

  // ---------- Review ----------

  /** The agent asks the owner on the card; the card goes to Review. */
  askOwner(boardId: string, cardId: string, input: AskInput, actor: Actor = "agent"): Card {
    const card = this.card(boardId, cardId);
    if (card.status === "done" || card.status === "archived") throw new InvalidError(`${card.title} is closed; move it back to Todo before asking about it.`);
    const at = now();
    const review = ask(card.review, input, at);
    const commits = input.commits?.length ? [...new Set([...card.commits, ...cleanCommits(input.commits)])] : card.commits;
    return transaction(this.db, () => {
      if (card.status !== "review") this.moveCard(boardId, cardId, { status: "review", position: "bottom" }, actor);
      this.db.prepare("UPDATE cards SET review = ?, commits = ?, updated_at = ? WHERE board_id = ? AND id = ?").run(JSON.stringify(review), JSON.stringify(commits), at, boardId, cardId);
      this.event(boardId, cardId, actor, "review.ask", `Asked the owner about ${card.title}`);
      return this.card(boardId, cardId);
    });
  }

  /** The owner answers and decides. */
  respondToReview(boardId: string, cardId: string, input: RespondInput, actor: Actor = "owner"): Card {
    const card = this.card(boardId, cardId);
    const at = now();
    const { review, status } = respond(card.review, input, at, card.title);
    return transaction(this.db, () => {
      if (status && status !== card.status) this.moveCard(boardId, cardId, { status, position: "top" }, actor);
      this.db.prepare("UPDATE cards SET review = ?, updated_at = ? WHERE board_id = ? AND id = ?").run(JSON.stringify(review), at, boardId, cardId);
      const summary = input.verdict === "done" ? `Marked ${card.title} done` : input.verdict === "move" && status ? `Moved ${card.title} to ${status} after review` : input.verdict === "save" ? `Answered part of the review of ${card.title}` : `Sent ${card.title} back to the agent`;
      this.event(boardId, cardId, actor, `review.${input.verdict}`, summary);
      return this.card(boardId, cardId);
    });
  }

  // ---------- History ----------

  events(boardId: string, limit = 100): BoardEvent[] {
    return this.db.prepare("SELECT id, board_id, card_id, at, actor, kind, summary FROM events WHERE board_id = ? ORDER BY id DESC LIMIT ?")
      .all(boardId, limit)
      .map((row) => {
        const value = row as Row;
        return {
          id: value.id as number,
          boardId: value.board_id as string,
          cardId: (value.card_id as string | null) ?? null,
          at: value.at as string,
          actor: value.actor as Actor,
          kind: value.kind as string,
          summary: value.summary as string,
        };
      });
  }

  /** One line of the board's history. */
  event(boardId: string, cardId: string | null, actor: Actor, kind: string, summary: string) {
    this.db.prepare("INSERT INTO events (board_id, card_id, at, actor, kind, summary) VALUES (?, ?, ?, ?, ?, ?)")
      .run(boardId, cardId, now(), actor, kind, summary);
  }

  private touchBoard(boardId: string, at: string) {
    this.db.prepare("UPDATE boards SET updated_at = ? WHERE id = ?").run(at, boardId);
  }
}

function unsortedNote(row: Row): UnsortedNote {
  return {
    id: row.id as string,
    text: row.text as string,
    media: JSON.parse(row.media as string) as Media[],
    createdAt: row.created_at as string,
    sortedAt: (row.sorted_at as string | null) ?? null,
    sortedInto: JSON.parse(row.sorted_into as string) as string[],
  };
}
