/**
 * Find `Number(url.searchParams.get(...))` in every API route.
 *
 * This one expression has caused five separate bugs across the repository:
 * Number(null) is 0, and Number.isInteger(0) is true, so a guard written as
 * "if (Number.isInteger(id))" silently treats a MISSING parameter as id 0.
 *
 * The consequences depend on the branch:
 *   list endpoint     -> takes the detail branch, returns 404, list silently empty
 *   delete endpoint   -> reports "not found" where it meant "no id given"
 *   filter parameter  -> filters by 0, returns nothing, while counts stay correct
 *
 * The last one is the worst, because the numbers next to the empty list are right
 * and the bug looks like a rendering problem.
 *
 * Run: node scripts/lint-params.mjs
 * Exits 1 if any site looks wrong.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const APPS_DIR = join(process.cwd(), "apps");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (name === "node_modules" || name === ".next" || name === "data") continue;
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (full.endsWith("route.ts")) out.push(full);
  }
  return out;
}

// A bare Number(url.searchParams.get(...)) is the bug. The `?? defaultValue` form is
// NOT: the fallback means a missing parameter never reaches Number as null, so there
// is nothing to mis-coerce. Matching the ?? inside the same call is what separates
// the two, and getting this wrong makes the linter noisy enough to be ignored.
const BAD = /Number\(\s*url\.searchParams\.get\(\s*[^)]*\)(?!\s*\?\?)/;
const BAD_LOOSE = /Number\(\s*url\.searchParams\.get\(/;
const SAFE = /=== null|=== undefined|\.trim\(\) === ""|optionalInt|parseInt\(/;

let problems = 0;
let scanned = 0;

for (const slug of readdirSync(APPS_DIR)) {
  const apiDir = join(APPS_DIR, slug, "app", "api");
  let files;
  try {
    files = walk(apiDir);
  } catch {
    continue;
  }

  for (const file of files) {
    scanned++;
    const lines = readFileSync(file, "utf8").split("\n");

    lines.forEach((line, i) => {
      if (!BAD_LOOSE.test(line)) return;
      // skip the safe `?? default` form explicitly
      if (/searchParams\.get\([^)]*\)\s*\?\?/.test(line)) return;
      if (!BAD.test(line)) return;

      // look at the surrounding context for a guard that distinguishes absent
      const context = lines.slice(i, Math.min(i + 5, lines.length)).join("\n");
      if (SAFE.test(line) || SAFE.test(context)) return;

      problems++;
      const rel = file.slice(process.cwd().length + 1).replace(/\\/g, "/");
      console.log(`${rel}:${i + 1}`);
      console.log(`  ${line.trim()}`);
      console.log(
        `  -> a missing parameter becomes 0, which is a valid integer\n`
      );
    });
  }
}

console.log(`scanned ${scanned} route files`);
if (problems === 0) {
  console.log("no unsafe searchParams integer coercion found");
} else {
  console.log(`${problems} unsafe coercion(s) found`);
  process.exit(1);
}
