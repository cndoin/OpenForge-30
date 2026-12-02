import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

/**
 * One SQLite file per app, created on first access.
 *
 * DATA_DIR is honoured so the Docker image can point at a mounted volume; the
 * local default is ./data so 'npm run start' just works with no setup.
 */
function dataDir(): string {
  const d = process.env.DATA_DIR || path.join(process.cwd(), "data");
  fs.mkdirSync(d, { recursive: true });
  return d;
}

let _db: Database.Database | null = null;

export function db(): Database.Database {
  if (_db) return _db;
  _db = new Database(path.join(dataDir(), "app.db"));
  // WAL so a read during a write does not block; without it the dashboard polls
  // lock the whole database.
  _db.pragma("journal_mode = WAL");
  _db.pragma("foreign_keys = ON");
  migrate(_db);
  return _db;
}

function migrate(d: Database.Database): void {
  d.exec(SCHEMA);
  // Columns added after v1 are applied here so an existing database keeps
  // working. Tables are CREATE IF NOT EXISTS; new columns are introspected.
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const cols = d
      .prepare(`PRAGMA table_info("${table}")`)
      .all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      d.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
    }
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS boards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS posts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id    INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open',
  author      TEXT NOT NULL DEFAULT '',
  votes       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS votes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  voter       TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id     INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  author      TEXT NOT NULL DEFAULT 'you',
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_votes_once ON votes(post_id, voter);
CREATE INDEX IF NOT EXISTS idx_posts_board ON posts(board_id, status);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, id);
`;

const ADDED_COLUMNS: [string, string, string][] = [];

export function resetForTests(): void {
  if (process.env.NODE_ENV === "production" && !process.env.ALLOW_RESET) return;
  const d = db();
  const tables = d
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as { name: string }[];
  for (const t of tables) {
    if (t.name.startsWith("sqlite_")) continue;
    d.exec(`DELETE FROM "${t.name}"`);
  }
}
