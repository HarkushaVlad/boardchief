// Brings a board from the old BoardChief (the Planban fork) into this one: cards in their column
// order, groups, the card layout fields, Details from spec.md (and plan.md), decisions and the
// review conversation. Creation dates come from the old board's own records.
//
//   node src/import/planban.ts --dir <old ~/.boardchief/repos/<board>> [--board id] [--title "Title"] [--data db]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { openDb, transaction } from "../core/db.ts";
import type { Review, Status } from "../core/model.ts";
import { spreadRanks } from "../core/rank.ts";
import { Store } from "../core/store.ts";

const STATUS_MAP: Record<string, Status> = {
  pending: "backlog",
  "up-next": "todo",
  "in-progress": "in-progress",
  review: "review",
  complete: "done",
  archived: "archived",
};

interface OldDecision { id: string; at: string; by: "owner" | "agent"; text: string; rejected: string | null; commits: string[] }
interface OldItem {
  id: string;
  title: string;
  status: string;
  priority: number;
  boardRank: number | null;
  groupRank: number | null;
  parentId: string | null;
  isGroup: boolean;
  goal?: string | null;
  doneWhen?: string[];
  summary: string | null;
  nextAction: string | null;
  tags: string[];
  blockedBy: string | null;
  review?: Review;
  decisions?: OldDecision[];
  updatedAt: string;
  completedAt: string | null;
}

function readText(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** The earliest time the old board recorded anything about each card. */
function firstSeen(dir: string): Map<string, string> {
  const seen = new Map<string, string>();
  const note = (id: unknown, at: unknown) => {
    if (typeof id !== "string" || typeof at !== "string") return;
    const known = seen.get(id);
    if (!known || at < known) seen.set(id, at);
  };
  for (const line of (readText(join(dir, "events.ndjson")) ?? "").split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line) as { cardId?: string; at?: string };
      note(event.cardId, event.at);
    } catch { /* a torn last line */ }
  }
  const index = JSON.parse(readText(join(dir, "history/index.json")) ?? "{\"entries\":[]}") as { entries: Array<{ createdAt: string; affectedCards: string[] }> };
  for (const entry of index.entries) for (const id of entry.affectedCards) note(id, entry.createdAt);
  return seen;
}

/** The document's top heading is dropped: the card already shows its title. */
function details(dir: string, id: string): string {
  const spec = (readText(join(dir, "items", id, "spec.md")) ?? "").replace(/^#\s+[^\n]*\n/u, "").trim();
  const plan = (readText(join(dir, "items", id, "plan.md")) ?? "").replace(/^#\s+.*\n/u, "").trim();
  return [spec, plan ? `## Plan\n\n${plan}` : ""].filter(Boolean).join("\n\n");
}

export function importPlanbanBoard(store: Store, input: { dir: string; boardId: string; title: string }) {
  const roadmap = JSON.parse(readFileSync(join(input.dir, "roadmap.json"), "utf8")) as { roadmapItems: OldItem[] };
  const seen = firstSeen(input.dir);
  const items = roadmap.roadmapItems;
  const db = store.db;
  store.createBoard({ id: input.boardId, title: input.title });

  // Column order: the old priority within each status (groups and their cards share one order).
  const ranks = new Map<string, string>();
  for (const status of Object.keys(STATUS_MAP)) {
    const column = items.filter((item) => item.status === status).sort((a, b) => a.priority - b.priority);
    spreadRanks(column.length).forEach((rank, index) => ranks.set(column[index]!.id, rank));
  }

  transaction(db, () => {
    const insertCard = db.prepare(`INSERT INTO cards
      (board_id, id, title, status, rank, group_id, is_group, goal, done_when, status_note, next_step, details, tags, blocked_by, review, created_at, updated_at, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    // Groups first, so their cards can point at them.
    for (const item of [...items].sort((a, b) => Number(b.isGroup) - Number(a.isGroup))) {
      const status = STATUS_MAP[item.status];
      if (!status) throw new Error(`${item.id}: unknown status ${item.status}.`);
      const createdAt = [seen.get(item.id), item.updatedAt].filter((value): value is string => Boolean(value)).sort()[0]!;
      insertCard.run(
        input.boardId, item.id, item.title, status, ranks.get(item.id)!,
        item.parentId, item.isGroup ? 1 : 0,
        item.goal ?? null, JSON.stringify(item.doneWhen ?? []),
        item.summary, item.nextAction, details(input.dir, item.id),
        JSON.stringify(item.tags ?? []), item.blockedBy, item.review ? JSON.stringify(item.review) : null,
        createdAt, item.updatedAt, item.completedAt,
      );
    }
    const insertDecision = db.prepare("INSERT INTO decisions (board_id, id, card_id, at, by, text, rejected, commits) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    for (const item of items) {
      for (const decision of item.decisions ?? []) {
        insertDecision.run(input.boardId, decision.id, item.id, decision.at, decision.by, decision.text, decision.rejected, JSON.stringify(decision.commits ?? []));
      }
    }
    db.prepare("INSERT INTO events (board_id, card_id, at, actor, kind, summary) VALUES (?, NULL, ?, 'owner', 'board.import', ?)")
      .run(input.boardId, new Date().toISOString(), `Imported ${items.length} cards from the old BoardChief`);
  });
  return { cards: items.length, decisions: items.reduce((sum, item) => sum + (item.decisions?.length ?? 0), 0) };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      dir: { type: "string" },
      board: { type: "string" },
      title: { type: "string" },
      data: { type: "string", default: process.env.BOARDCHIEF_DATA ?? resolve("data/boardchief.db") },
    },
  });
  if (!values.dir || !existsSync(join(values.dir, "roadmap.json"))) throw new Error("Give --dir: an old board folder holding roadmap.json.");
  const old = JSON.parse(readFileSync(join(values.dir, "roadmap.json"), "utf8")) as { project?: { id?: string; title?: string } };
  const boardId = values.board ?? old.project?.id ?? "board";
  const title = values.title ?? old.project?.title ?? boardId;
  const store = new Store(openDb(values.data));
  const result = importPlanbanBoard(store, { dir: values.dir, boardId, title });
  console.log(`Imported ${result.cards} cards and ${result.decisions} decisions into ${boardId} (${values.data}).`);
  const items = readdirSync(join(values.dir, "items")).length;
  if (items < result.cards) console.log(`Note: only ${items} card folders held Details.`);
}
