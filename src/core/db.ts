// One SQLite file holds every board. Migrations run in order on open; each runs once.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS: Array<string | ((db: Db) => void)> = [
  `
  CREATE TABLE boards (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE cards (
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    rank TEXT NOT NULL,
    group_id TEXT,
    is_group INTEGER NOT NULL DEFAULT 0,
    goal TEXT,
    done_when TEXT NOT NULL DEFAULT '[]',
    status_note TEXT,
    next_step TEXT,
    details TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    blocked_by TEXT,
    review TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    PRIMARY KEY (board_id, id)
  );
  CREATE INDEX cards_by_column ON cards (board_id, status, rank);
  CREATE TABLE decisions (
    board_id TEXT NOT NULL,
    id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    at TEXT NOT NULL,
    by TEXT NOT NULL,
    text TEXT NOT NULL,
    rejected TEXT,
    commits TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (board_id, id),
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id) ON DELETE CASCADE
  );
  CREATE INDEX decisions_by_card ON decisions (board_id, card_id, at);
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    card_id TEXT,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    data TEXT
  );
  CREATE INDEX events_by_board ON events (board_id, id);
  `,
  // Which agent recorded a decision: claude-code, codex, or another MCP client's name.
  `ALTER TABLE decisions ADD COLUMN agent TEXT;`,
  // Groups are gone: a group card stays as a plain card, its cards stand alone.
  `ALTER TABLE cards DROP COLUMN group_id;
   ALTER TABLE cards DROP COLUMN is_group;`,
  // Conversations started from the board, run by the owner's computer (dropped below).
  `CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL,
    card_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT,
    title TEXT,
    cwd TEXT,
    state TEXT NOT NULL,
    error TEXT,
    config TEXT NOT NULL DEFAULT '[]',
    usage TEXT,
    rev INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id) ON DELETE CASCADE ON UPDATE CASCADE
  );
  CREATE INDEX runs_by_card ON runs (board_id, card_id, created_at);
  CREATE TABLE run_items (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    seq INTEGER NOT NULL,
    rev INTEGER NOT NULL,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (run_id, key)
  );
  CREATE INDEX run_items_by_rev ON run_items (run_id, rev);`,
  // A run that took over a session begun in a terminal: its start is in the conversation archive.
  `ALTER TABLE runs ADD COLUMN continues INTEGER NOT NULL DEFAULT 0;`,
  // The board no longer starts conversations: agents run in their own apps, the board keeps their archive.
  `DROP TABLE run_items;
   DROP TABLE runs;`,
  // Loose notes the owner writes down for an agent to sort into cards later (now named Unsorted).
  `CREATE TABLE inbox (
     board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     id TEXT NOT NULL,
     text TEXT NOT NULL,
     media TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL,
     sorted_at TEXT,
     sorted_into TEXT NOT NULL DEFAULT '[]',
     PRIMARY KEY (board_id, id)
   );`,
  // The owner named it Unsorted: what they write down that is not sorted into cards yet.
  `ALTER TABLE inbox RENAME TO unsorted;`,
  // Ids a board had before it was renamed: links and conversations that name them still lead to it.
  `CREATE TABLE former_board_ids (
     id TEXT PRIMARY KEY,
     board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE
   );`,
  // Card ids came from titles, so links could be long and in any alphabet. New cards get short ids
  // (c-7f3a2b); the ids that are not plain Latin are replaced, and still lead to their cards.
  `CREATE TABLE former_card_ids (
     board_id TEXT NOT NULL,
     id TEXT NOT NULL,
     card_id TEXT NOT NULL,
     PRIMARY KEY (board_id, id),
     FOREIGN KEY (board_id, card_id) REFERENCES cards(board_id, id) ON DELETE CASCADE ON UPDATE CASCADE
   );
   PRAGMA defer_foreign_keys = ON;
   INSERT INTO former_card_ids (board_id, id, card_id)
     SELECT board_id, id, 'c-' || lower(hex(randomblob(3))) FROM cards WHERE id GLOB '*[^a-z0-9-]*';
   UPDATE cards SET id = f.card_id FROM former_card_ids f WHERE f.board_id = cards.board_id AND f.id = cards.id;
   UPDATE cards SET blocked_by = f.card_id FROM former_card_ids f WHERE f.board_id = cards.board_id AND f.id = cards.blocked_by;
   UPDATE decisions SET card_id = f.card_id FROM former_card_ids f WHERE f.board_id = decisions.board_id AND f.id = decisions.card_id;
   UPDATE events SET card_id = f.card_id FROM former_card_ids f WHERE f.board_id = events.board_id AND f.id = events.card_id;
   UPDATE unsorted SET sorted_into = (
     SELECT json_group_array(coalesce((SELECT f.card_id FROM former_card_ids f WHERE f.board_id = unsorted.board_id AND f.id = entry.value), entry.value))
     FROM json_each(unsorted.sorted_into) entry);`,
  // What was written about those cards names them by the new ids too.
  (db) => {
    const former = db.prepare("SELECT board_id, id, card_id FROM former_card_ids ORDER BY length(id) DESC").all() as { board_id: string; id: string; card_id: string }[];
    const texts = { cards: ["goal", "done_when", "status_note", "next_step", "details", "review"], decisions: ["text", "rejected"], unsorted: ["text"] };
    for (const { board_id: board, id, card_id: card } of former) {
      for (const [from, to] of [
        [`boardchief:${board}/${id}`, `boardchief:${board}/${card}`],
        [`/b/${board}/c/${id}`, `/b/${board}/c/${card}`],
        [`/b/${board}/c/${encodeURIComponent(id)}`, `/b/${board}/c/${card}`],
      ] as const) {
        for (const [table, columns] of Object.entries(texts)) {
          for (const column of columns) db.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?)`).run(from, to, from);
        }
      }
    }
  },
  // Git branch the card's work lives on, when not on the default branch.
  (db) => {
    const columns = db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "branch")) db.exec("ALTER TABLE cards ADD COLUMN branch TEXT");
  },
  // Commit hashes linked directly to a card.
  (db) => {
    const columns = db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "commits")) db.exec("ALTER TABLE cards ADD COLUMN commits TEXT NOT NULL DEFAULT '[]'");
  },
  // Strip retired "owner" and "agent" tags from existing cards.
  (db) => {
    const retired = new Set(["owner", "agent"]);
    const rows = db.prepare("SELECT board_id, id, tags FROM cards").all() as Array<{ board_id: string; id: string; tags: string }>;
    const update = db.prepare("UPDATE cards SET tags = ? WHERE board_id = ? AND id = ?");
    for (const row of rows) {
      const tags = JSON.parse(row.tags) as string[];
      const filtered = tags.filter((tag) => !retired.has(tag.toLowerCase()));
      if (filtered.length !== tags.length) update.run(JSON.stringify(filtered), row.board_id, row.id);
    }
  },
  // Optional card color for visual grouping on the board.
  (db) => {
    const columns = db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "color")) db.exec("ALTER TABLE cards ADD COLUMN color TEXT");
  },
  // Card type (feature, bug, refactor, chore, docs, idea).
  (db) => {
    const columns = db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "type")) db.exec("ALTER TABLE cards ADD COLUMN type TEXT");
  },
  // Pictures, videos and documents attached directly to a card.
  (db) => {
    const columns = db.prepare("PRAGMA table_info(cards)").all() as Array<{ name: string }>;
    if (!columns.some((column) => column.name === "media")) db.exec("ALTER TABLE cards ADD COLUMN media TEXT NOT NULL DEFAULT '[]'");
  },
];

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let index = version; index < MIGRATIONS.length; index += 1) {
    transaction(db, () => {
      const migration = MIGRATIONS[index]!;
      if (typeof migration === "string") db.exec(migration);
      else migration(db);
      db.exec(`PRAGMA user_version = ${index + 1}`);
    });
  }
  return db;
}

/** Runs `work` in one transaction: all of it lands, or none of it. Nested calls join the outer one. */
export function transaction<T>(db: Db, work: () => T): T {
  if (db.isTransaction) return work();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
