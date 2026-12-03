// Rebuild every app from the current tree and report the true state.
//
// Every earlier "builds clean" claim was true at the moment each app was written. This
// checks the claim against the tree as it stands now, after thirty apps' worth of shared
// scaffolding changes, gitignore edits and Node version drift.
import { readdirSync, existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { dirname, join, resolve as resolvePath } from "node:path";

// Derive the repository root from this file's own location.
//
// This used to be a hardcoded absolute path ("E:/github管理/OpenForge-30"), which meant the
// verifier only ever ran on its author's machine. Anything that claims to check the build
// has to work on the machine that is doing the checking.
import { fileURLToPath } from "node:url";

const root = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const appsDir = join(root, "apps");

const apps = readdirSync(appsDir)
  .filter((name) => /^\d{2}-/.test(name))
  .sort();

console.log(`checking ${apps.length} apps\n`);

const results = [];

for (const app of apps) {
  const dir = join(appsDir, app);
  const started = Date.now();

  let buildOk = false;
  let buildOut = "";

  try {
    buildOut = execSync("npm run build 2>&1", {
      cwd: dir,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", CI: "1" },
      timeout: 300000,
      maxBuffer: 32 * 1024 * 1024,
    });
    buildOk = true;
  } catch (error) {
    buildOut = String(error.stdout ?? "") + String(error.stderr ?? "");
    buildOk = false;
  }

  // A build that prints "Compiled successfully" but exits non-zero is not a pass.
  const compiled = /Compiled successfully/.test(buildOut);
  const typeError = /Type error:/.test(buildOut);
  const failed = /Failed to compile/.test(buildOut);

  // Structural facts that are easy to claim and easy to skip.
  const hasDockerfile = existsSync(join(dir, "Dockerfile"));
  const hasCompose = existsSync(join(dir, "docker-compose.yml"));
  const hasTests = existsSync(join(dir, "tests", "e2e.spec.ts"));
  const hasRoute = readdirSync(join(dir, "app", "api")).length > 0;

  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const hasNativeFix =
    readFileSync(join(dir, "next.config.mjs"), "utf8").includes("better-sqlite3");

  const seconds = Math.round((Date.now() - started) / 1000);

  const clean = buildOk && compiled && !typeError && !failed;

  results.push({
    app,
    clean,
    hasDockerfile,
    hasCompose,
    hasTests,
    hasRoute,
    hasNativeFix,
    seconds,
  });

  const flags = [
    clean ? "BUILD OK" : "BUILD FAIL",
    hasDockerfile ? "docker" : "NO-DOCKER",
    hasCompose ? "compose" : "NO-COMPOSE",
    hasTests ? "tests" : "NO-TESTS",
    hasNativeFix ? "native" : "NO-NATIVE-FIX",
  ];

  console.log(`${clean ? "  ok" : "FAIL"} ${app.padEnd(30)} ${String(seconds).padStart(3)}s  ${flags.join(" ")}`);

  if (!clean) {
    const lines = buildOut.split("\n").filter((l) => /error|Error|Failed/i.test(l));
    for (const line of lines.slice(0, 6)) console.log(`       ${line.trim()}`);
  }
}

const clean = results.filter((r) => r.clean).length;
const missing = results.filter(
  (r) => !r.hasDockerfile || !r.hasCompose || !r.hasTests || !r.hasNativeFix
);

console.log("");
console.log(`clean builds: ${clean}/${results.length}`);
console.log(`docker+compose+tests+native-fix present in every app: ${missing.length === 0 ? "yes" : "NO"}`);
if (missing.length) {
  for (const m of missing) console.log(`  incomplete: ${m.app}`);
}
console.log(`total build time: ${results.reduce((s, r) => s + r.seconds, 0)}s`);

process.exit(clean === results.length && missing.length === 0 ? 0 : 1);
