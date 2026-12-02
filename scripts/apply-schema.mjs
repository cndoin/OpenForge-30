import fs from "node:fs";

/**
 * Write an app's schema into lib/db.ts by replacing the placeholder.
 *
 * Shared by every app. Passing the SQL in rather than heredoc-ing it through
 * PowerShell avoids the quoting problems that come with SQL containing single
 * quotes and backticks.
 */

const [, , slug, sqlPath] = process.argv;
if (!slug || !sqlPath) {
  console.error("usage: node scripts/apply-schema.mjs <slug> <path-to.sql>");
  process.exit(2);
}

const dbPath = new URL(`../apps/${slug}/lib/db.ts`, import.meta.url);
const sql = fs.readFileSync(sqlPath, "utf8").trim();

let src = fs.readFileSync(dbPath, "utf8");
if (!src.includes("-- APP_SCHEMA --")) {
  console.error(`${slug}: schema placeholder not found in lib/db.ts`);
  process.exit(1);
}

// The placeholder sits inside a template literal, so a backtick or ${ in the SQL
// would end the literal. Reject rather than produce a broken file.
if (sql.includes("`") || sql.includes("${")) {
  console.error("schema contains a backtick or ${, which would break the template literal");
  process.exit(1);
}

src = src.replace("-- APP_SCHEMA --", sql);
fs.writeFileSync(dbPath, src, "utf8");

const tables = (sql.match(/CREATE TABLE IF NOT EXISTS\s+(\w+)/g) || []).map((m) =>
  m.replace(/CREATE TABLE IF NOT EXISTS\s+/, "")
);
const indexes = (sql.match(/CREATE INDEX/g) || []).length;
console.log(`${slug}: schema applied`);
console.log(`  tables : ${tables.join(", ")}`);
console.log(`  indexes: ${indexes}`);
