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
CREATE TABLE IF NOT EXISTS sites (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  domain      TEXT NOT NULL UNIQUE,
  timezone    TEXT NOT NULL DEFAULT 'UTC',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pageviews (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id     INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  path        TEXT NOT NULL DEFAULT '/',
  referrer    TEXT NOT NULL DEFAULT '',
  country     TEXT NOT NULL DEFAULT '',
  device      TEXT NOT NULL DEFAULT 'desktop',
  browser     TEXT NOT NULL DEFAULT '',
  is_new      INTEGER NOT NULL DEFAULT 0,
  visitor_id  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pv_site_time ON pageviews(site_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pv_path ON pageviews(site_id, path);
CREATE INDEX IF NOT EXISTS idx_pv_visitor ON pageviews(site_id, visitor_id);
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
