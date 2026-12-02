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
CREATE TABLE IF NOT EXISTS collections (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id  INTEGER REFERENCES collections(id) ON DELETE SET NULL,
  parent_id      INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  title          TEXT NOT NULL DEFAULT 'Untitled',
  slug           TEXT NOT NULL,
  body           TEXT NOT NULL DEFAULT '',
  position       INTEGER NOT NULL DEFAULT 0,
  published      INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A slug identifies a document inside a collection. Unique per collection rather
-- than globally, because two collections may legitimately both have a "getting-started".
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_slug
  ON documents(collection_id, slug);
CREATE INDEX IF NOT EXISTS idx_documents_parent ON documents(parent_id, position);

CREATE TABLE IF NOT EXISTS revisions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title        TEXT NOT NULL DEFAULT '',
  body         TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_revisions_document ON revisions(document_id, id DESC);

-- Backlinks: which documents mention which. Edges are stored explicitly so that
-- "what links here" is a query rather than a scan of every body.
CREATE TABLE IF NOT EXISTS links (
  source_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  target_id  INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  PRIMARY KEY (source_id, target_id)
);

CREATE INDEX IF NOT EXISTS idx_links_target ON links(target_id);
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
