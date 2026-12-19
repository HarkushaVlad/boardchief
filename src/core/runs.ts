// The conversations started from the board, as the server keeps them: one row per run, and its items
// (core/run.ts says what they are). Items are written as the computer streams them; they leave no
// line in the board's history, so a streaming answer never makes open boards read themselves again.
import { randomBytes } from "node:crypto";
import { transaction } from "./db.ts";
import { foldUpdate, permissionItem, type Attachment, type Fold, type Run, type RunConfigOption, type RunItem, type RunState } from "./run.ts";
import type { SessionAgent } from "./conversation.ts";
import { InvalidError, NotFoundError, type Store } from "./store.ts";

type Row = Record<string, unknown>;

const MAX_MESSAGE = 20_000;

function now() {
  return new Date().toISOString();
}

function runFromRow(row: Row): Run {
  return {
    id: row.id as string,
    boardId: row.board_id as string,
    cardId: row.card_id as string,
    agent: row.agent as SessionAgent,
    sessionId: (row.session_id as string | null) ?? null,
    continues: row.continues === 1,
    // Titles kept before the board cut its note off are cut on the way out.
    title: ownWords((row.title as string | null) ?? null),
    cwd: (row.cwd as string | null) ?? null,
    state: row.state as RunState,
    error: (row.error as string | null) ?? null,
    config: JSON.parse(row.config as string) as RunConfigOption[],
    usage: row.usage ? JSON.parse(row.usage as string) as Run["usage"] : null,
    rev: row.rev as number,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function itemFromRow(row: Row): RunItem {
  return { ...(JSON.parse(row.data as string) as Omit<RunItem, "seq" | "rev" | "key" | "kind" | "at">), seq: row.seq as number, rev: row.rev as number, key: row.key as string, kind: row.kind as RunItem["kind"], at: row.at as string };
}

export class Runs {
  private readonly store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  private get db() {
    return this.store.db;
  }

  run(id: string): Run {
    const row = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    if (!row) throw new NotFoundError(`No conversation ${id}.`);
    return runFromRow(row as Row);
  }

  forCard(boardId: string, cardId: string): Run[] {
    return this.db.prepare("SELECT * FROM runs WHERE board_id = ? AND card_id = ? ORDER BY created_at DESC").all(boardId, cardId).map((row) => runFromRow(row as Row));
  }

  /** The runs at work or waiting on the owner, for the board's tiles. */
  active(boardId: string): Run[] {
    return this.db.prepare("SELECT * FROM runs WHERE board_id = ? AND state IN ('starting', 'working', 'waiting') ORDER BY created_at").all(boardId).map((row) => runFromRow(row as Row));
  }

  /** Items changed after a rev the page already has (0: all of them), in conversation order. */
  items(runId: string, since = 0): RunItem[] {
    return this.db.prepare("SELECT * FROM run_items WHERE run_id = ? AND rev > ? ORDER BY seq").all(runId, since).map((row) => itemFromRow(row as Row));
  }

  /** The owner starts a conversation on a card with its first message. */
  /** `from`: a session begun in a terminal that this run takes over. */
  start(boardId: string, cardId: string, agent: SessionAgent, text: string, attachments: Attachment[] = [], from?: { sessionId: string; title: string | null }): Run {
    const card = this.store.card(boardId, cardId);
    const message = clean(text, attachments);
    const id = `r-${randomBytes(4).toString("hex")}`;
    const at = now();
    return transaction(this.db, () => {
      this.db.prepare("INSERT INTO runs (id, board_id, card_id, agent, session_id, title, continues, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'starting', ?, ?)")
        .run(id, boardId, cardId, agent, from?.sessionId ?? null, from ? from.title : ownWords(text.split("\n").find((line) => line.trim()) ?? null), from ? 1 : 0, at, at);
      this.put(id, [{ key: `user:${at}`, kind: "user", at, text: message, ...(attachments.length ? { attachments } : {}) }]);
      this.store.event(boardId, cardId, "owner", "run.start", `Started ${agent === "codex" ? "Codex" : "Claude Code"} on ${card.title}`);
      return this.run(id);
    });
  }

  /** The owner's next message; the agent takes it when its turn ends. */
  say(runId: string, text: string, attachments: Attachment[] = []): RunItem {
    const message = clean(text, attachments);
    const at = now();
    return transaction(this.db, () => {
      this.put(runId, [{ key: `user:${at}`, kind: "user", at, text: message, ...(attachments.length ? { attachments } : {}) }]);
      // At work already, the agent takes it after the turn; otherwise it starts the next turn.
      if (!["working", "waiting"].includes(this.run(runId).state)) this.setState(runId, "starting", null);
      return this.items(runId).at(-1)!;
    });
  }

  /** The computer opened the agent's session for the run. */
  opened(runId: string, sessionId: string, cwd: string, config: RunConfigOption[]): void {
    this.db.prepare("UPDATE runs SET session_id = ?, cwd = ?, config = ?, state = CASE WHEN state = 'starting' THEN 'working' ELSE state END, updated_at = ? WHERE id = ?")
      .run(sessionId, cwd, JSON.stringify(config), now(), runId);
  }

  /** One ACP session/update; returns the items it changed. */
  update(runId: string, update: Record<string, unknown> & { sessionUpdate: string }): RunItem[] {
    return transaction(this.db, () => {
      const existing = new Map(this.items(runId).map((item) => [item.key, item]));
      const last = [...existing.values()].at(-1) ?? null;
      const fold = foldUpdate(update, existing, last, now());
      this.applyRun(runId, fold);
      const before = this.run(runId).rev;
      this.put(runId, fold.items);
      if (this.run(runId).state === "starting") this.setState(runId, "working", null);
      return this.items(runId, before);
    });
  }

  /** Adds or replaces items, each with the run's next rev. */
  put(runId: string, items: Fold["items"]): void {
    if (!items.length) return;
    const run = this.run(runId);
    let rev = run.rev;
    const nextSeq = ((this.db.prepare("SELECT max(seq) AS seq FROM run_items WHERE run_id = ?").get(runId) as { seq: number | null }).seq ?? 0) + 1;
    let seq = nextSeq;
    for (const item of items) {
      rev += 1;
      const { key, kind, at, ...data } = item;
      const known = this.db.prepare("SELECT seq FROM run_items WHERE run_id = ? AND key = ?").get(runId, key) as { seq: number } | undefined;
      if (known) {
        this.db.prepare("UPDATE run_items SET rev = ?, data = ? WHERE run_id = ? AND key = ?").run(rev, JSON.stringify(data), runId, key);
      } else {
        this.db.prepare("INSERT INTO run_items (run_id, key, seq, rev, kind, at, data) VALUES (?, ?, ?, ?, ?, ?, ?)").run(runId, key, seq, rev, kind, at, JSON.stringify(data));
        seq += 1;
      }
    }
    this.db.prepare("UPDATE runs SET rev = ?, updated_at = ? WHERE id = ?").run(rev, now(), runId);
  }

  private applyRun(runId: string, fold: Fold) {
    const { title, usage, config } = fold.run;
    // An agent that titles the conversation by its first message would show the board's note on it.
    if (title !== undefined) this.db.prepare("UPDATE runs SET title = ? WHERE id = ?").run(ownWords(title), runId);
    // The agent reports the cost now and then: a report without it keeps the last one.
    if (usage) this.db.prepare("UPDATE runs SET usage = ? WHERE id = ?").run(JSON.stringify({ ...usage, cost: usage.cost ?? this.run(runId).usage?.cost ?? null }), runId);
    if (config !== undefined) this.db.prepare("UPDATE runs SET config = ? WHERE id = ?").run(JSON.stringify(config), runId);
  }

  setState(runId: string, state: RunState, error: string | null): void {
    this.db.prepare("UPDATE runs SET state = ?, error = ?, updated_at = ? WHERE id = ?").run(state, error, now(), runId);
  }

  setConfig(runId: string, configId: string, value: string): void {
    const run = this.run(runId);
    const config = run.config.map((option) => (option.id === configId ? { ...option, value } : option));
    this.db.prepare("UPDATE runs SET config = ? WHERE id = ?").run(JSON.stringify(config), runId);
  }

  /** The agent asks before a step: the run waits on the owner. */
  ask(runId: string, requestId: string, request: Parameters<typeof permissionItem>[1]): RunItem {
    const item = permissionItem(requestId, request, now());
    return transaction(this.db, () => {
      this.put(runId, [item]);
      this.setState(runId, "waiting", null);
      return this.items(runId).find((entry) => entry.key === item.key)!;
    });
  }

  /** Marks a permission request answered; the computer passes the answer to the agent. */
  answer(runId: string, requestId: string, optionId: string): RunItem {
    const item = this.items(runId).find((entry) => entry.key === `permission:${requestId}`);
    if (!item?.permission) throw new NotFoundError("No such request in this conversation.");
    if (item.permission.answer) throw new InvalidError("That request was already answered.");
    if (!item.permission.options.some((option) => option.id === optionId)) throw new InvalidError("Pick one of the request's options.");
    return transaction(this.db, () => {
      this.put(runId, [{ key: item.key, kind: item.kind, at: item.at, permission: { ...item.permission!, answer: optionId } }]);
      if (!this.pending(runId).length) this.setState(runId, "working", null);
      return this.items(runId).find((entry) => entry.key === item.key)!;
    });
  }

  /** Permission requests still open, which the end of a turn cancels. */
  pending(runId: string): RunItem[] {
    return this.items(runId).filter((item) => item.permission && !item.permission.answer);
  }

  /** The turn ended: open requests are void, and the run waits for the owner's next message. */
  turnEnded(runId: string, error: string | null): RunItem[] {
    return transaction(this.db, () => {
      const before = this.run(runId).rev;
      this.put(runId, this.pending(runId).map((item) => ({ key: item.key, kind: item.kind, at: item.at, permission: { ...item.permission!, answer: "cancelled" } })));
      this.setState(runId, error ? "failed" : "idle", error);
      return this.items(runId, before);
    });
  }

  /** The computer went away mid-turn: those runs stop where they are. */
  interrupted(boardIds: string[], error: string): Run[] {
    const runs = boardIds.flatMap((boardId) => this.active(boardId));
    for (const run of runs) this.turnEnded(run.id, error);
    return runs.map((run) => this.run(run.id));
  }
}

/** A message is words, or at least something attached. */
function clean(text: string, attachments: Attachment[]): string {
  if (typeof text !== "string" || (!text.trim() && !attachments.length)) throw new InvalidError("Write what the agent should do.");
  if (text.length > MAX_MESSAGE) throw new InvalidError(`Keep a message under ${MAX_MESSAGE} characters.`);
  return text.trim();
}

/** A conversation's title in the owner's words: the board's note on the card is cut off, and it stays one short line. */
function ownWords(title: string | null): string | null {
  const own = title?.replace(/\s*\((?:This conversation is about|Sent from the board)[\s\S]*$/u, "").trim();
  if (!own) return null;
  return own.length > 80 ? `${own.slice(0, 79).trimEnd()}…` : own;
}
