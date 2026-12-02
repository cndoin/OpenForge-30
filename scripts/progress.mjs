import fs from "node:fs";

/**
 * Update one app's entry in PROGRESS.json.
 *
 *   node scripts/progress.mjs 02-linear-lite --status done --tests 10 \
 *        --screenshots 2 --summary "..."
 *
 * A script rather than an ad-hoc edit because PowerShell's ConvertFrom-Json
 * returns objects whose new properties cannot be assigned, which silently left
 * PROGRESS.json unchanged while a commit went out claiming otherwise. Doing it in
 * node means the file either updates or the process fails loudly.
 */

const [, , slug, ...rest] = process.argv;
if (!slug) {
  console.error("usage: node scripts/progress.mjs <slug> [--key value]...");
  process.exit(2);
}

const path = new URL("../PROGRESS.json", import.meta.url);
const doc = JSON.parse(fs.readFileSync(path, "utf8"));

const entry = doc.apps.find((a) => a.slug === slug);
if (!entry) {
  console.error(`no app with slug ${slug}`);
  process.exit(1);
}

const numeric = new Set(["tests", "screenshots", "n", "port"]);

for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i].replace(/^--/, "");
  const raw = rest[i + 1];
  if (raw === undefined) {
    console.error(`missing value for --${key}`);
    process.exit(2);
  }
  entry[key] = numeric.has(key) ? Number(raw) : raw;
}

entry.updatedAt = new Date().toISOString();

fs.writeFileSync(path, JSON.stringify(doc, null, 2) + "\n", "utf8");

const done = doc.apps.filter((a) => a.status === "done");
console.log(`${slug}: ${entry.status}`);
console.log(`${done.length}/${doc.apps.length} apps done`);
