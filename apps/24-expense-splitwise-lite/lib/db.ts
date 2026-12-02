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
CREATE TABLE IF NOT EXISTS groups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS members (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name      TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_members_group_name ON members(group_id, name);

CREATE TABLE IF NOT EXISTS expenses (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  description  TEXT NOT NULL,
  -- integer cents; there is no float column in this schema and there never will be
  amount_cents INTEGER NOT NULL,
  paid_by      INTEGER NOT NULL REFERENCES members(id),
  split_mode   TEXT NOT NULL DEFAULT 'equal',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shares (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id   INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  member_id    INTEGER NOT NULL REFERENCES members(id),
  -- integer cents, and the sum of shares equals amount_cents exactly
  amount_cents INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shares_expense ON shares(expense_id);
CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(group_id, id DESC);

CREATE TABLE IF NOT EXISTS settlements (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id     INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  from_member  INTEGER NOT NULL REFERENCES members(id),
  to_member    INTEGER NOT NULL REFERENCES members(id),
  amount_cents INTEGER NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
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
