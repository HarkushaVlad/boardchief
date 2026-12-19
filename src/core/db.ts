// One SQLite file holds every board. Migrations run in order on open; each runs once.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MIGRATIONS: string[] = [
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
];

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  for (let index = version; index < MIGRATIONS.length; index += 1) {
    transaction(db, () => {
      db.exec(MIGRATIONS[index]!);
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
