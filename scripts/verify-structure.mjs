/**
 * Check that PROGRESS.json, apps/ and each app's files agree.
 *
 * Run by CI on every push. Deliberately dependency-free and fast: it reads the manifest and
 * the filesystem, and exits non-zero with a specific message on the first disagreement.
 *
 * What it does NOT do is build anything. Rebuilding thirty Next.js apps is a weekly job, not a
 * per-push one; see .github/workflows/ci.yml.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

// --- the manifest parses ---------------------------------------------------------

const manifestPath = join(root, "PROGRESS.json");
if (!existsSync(manifestPath)) {
  console.error("PROGRESS.json is missing");
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch (error) {
  console.error(`PROGRESS.json is not valid JSON: ${error.message}`);
  process.exit(1);
}

if (!Array.isArray(manifest.apps)) {
  console.error("PROGRESS.json has no apps array");
  process.exit(1);
}

// --- every manifest entry has a directory, and vice versa -------------------------

const appsDir = join(root, "apps");
const dirs = readdirSync(appsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d{2}-/.test(entry.name))
  .map((entry) => entry.name)
  .sort();

const slugs = manifest.apps.map((app) => app.slug).sort();

for (const slug of slugs) {
  if (!dirs.includes(slug)) {
    problems.push(`manifest lists "${slug}" but apps/${slug} does not exist`);
  }
}

for (const dir of dirs) {
  if (!slugs.includes(dir)) {
    problems.push(`apps/${dir} exists but is not listed in PROGRESS.json`);
  }
}

// --- numbering is unique and contiguous ------------------------------------------

const numbers = manifest.apps.map((app) => app.n).sort((a, b) => a - b);
for (let i = 0; i < numbers.length; i++) {
  if (numbers[i] !== i + 1) {
    problems.push(`app numbering is not contiguous: expected ${i + 1}, found ${numbers[i]}`);
    break;
  }
}

// --- each app has what a Next.js app needs ---------------------------------------

for (const dir of dirs) {
  const appDir = join(appsDir, dir);

  if (!existsSync(join(appDir, "package.json"))) {
    problems.push(`apps/${dir}/package.json is missing`);
    continue;
  }

  // A build script is how the app is verified; without one there is nothing to run.
  try {
    const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
    if (!pkg.scripts || !pkg.scripts.build) {
      problems.push(`apps/${dir}/package.json has no build script`);
    }
  } catch {
    problems.push(`apps/${dir}/package.json is not valid JSON`);
  }

  // Sources, whichever shape the app uses.
  const hasSrc = ["src", "app", "pages"].some((candidate) => existsSync(join(appDir, candidate)));
  if (!hasSrc) {
    problems.push(`apps/${dir} has no src/, app/ or pages/ directory`);
  }
}

// --- report ----------------------------------------------------------------------

if (problems.length > 0) {
  console.error(`${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `OK: ${manifest.apps.length} apps in the manifest, ${dirs.length} directories, all consistent.`
);

// The README's headline claim, restated from data rather than prose.
const totalTests = manifest.apps.reduce((sum, app) => sum + (Number(app.tests) || 0), 0);
const done = manifest.apps.filter((app) => app.status === "done").length;
console.log(`    ${done}/${manifest.apps.length} apps marked done, ${totalTests} tests recorded`);
