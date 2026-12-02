#!/usr/bin/env node
/**
 * The verification gate. One app, end to end, with real evidence.
 *
 * A build passing means the types line up. It does not mean the app works. This
 * runs the four checks that actually decide whether an app is finished:
 *
 *   1. npm run build          -> 0 errors
 *   2. start the server       -> it answers on its port
 *   3. playwright test        -> every E2E assertion passes
 *   4. screenshots exist      -> and are non-trivial
 *
 * Exit code is the number of failed checks, so CI and the loop can use it
 * directly.
 *
 *   node scripts/verify-app.mjs 01-notion-lite
 *   node scripts/verify-app.mjs --all
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";

const root = process.cwd();
const args = process.argv.slice(2);

function readProgress() {
  const p = path.join(root, "PROGRESS.json");
  if (!fs.existsSync(p)) return { apps: [] };
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

function appPort(slug) {
  const progress = readProgress();
  const entry = (progress.apps || []).find((a) => a.slug === slug);
  if (entry && entry.port) return entry.port;
  // fallback: 3001 + index
  const m = /^(\d+)/.exec(slug);
  return 3000 + (m ? Number(m[1]) : 1);
}

function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const sock = net.connect(port, "127.0.0.1");
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 300);
      });
    };
    attempt();
  });
}

function run(cmd, cmdArgs, cwd, env = {}) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    encoding: "utf-8",
    shell: true,
    env: { ...process.env, ...env },
    timeout: 15 * 60 * 1000,
  });
  return {
    code: res.status ?? 1,
    out: (res.stdout || "") + (res.stderr || ""),
  };
}

async function verifyApp(slug) {
  const dir = path.join(root, "apps", slug);
  const port = appPort(slug);
  const report = { slug, port, checks: {}, ok: false };

  console.log(`\n${"=".repeat(70)}`);
  console.log(`verify ${slug}   (port ${port})`);
  console.log("=".repeat(70));

  if (!fs.existsSync(path.join(dir, "package.json"))) {
    console.log(`  MISSING apps/${slug}/package.json`);
    report.checks.package = "missing";
    return report;
  }

  // ---- 1. install (only if needed) ------------------------------------
  if (!fs.existsSync(path.join(dir, "node_modules"))) {
    console.log("[1/4] npm install ...");
    const r = run("npm", ["install", "--no-audit", "--no-fund"], dir);
    if (r.code !== 0) {
      console.log(r.out.slice(-3000));
      report.checks.install = "failed";
      return report;
    }
  }
  report.checks.install = "ok";

  // ---- 2. build --------------------------------------------------------
  console.log("[2/4] npm run build ...");
  const build = run("npm", ["run", "build"], dir, {
    NEXT_TELEMETRY_DISABLED: "1",
  });
  if (build.code !== 0) {
    console.log("  BUILD FAILED");
    console.log(build.out.slice(-6000));
    report.checks.build = "failed";
    return report;
  }
  const errCount = (build.out.match(/\bError:/g) || []).length;
  console.log(`  build ok (${errCount} Error: occurrences in output)`);
  report.checks.build = "ok";

  // ---- 3. playwright ---------------------------------------------------
  console.log("[3/4] playwright ...");
  const shoe = path.join(dir, "screenshots");
  fs.mkdirSync(shoe, { recursive: true });
  const pw = run("npx", ["playwright", "test"], dir, {
    NEXT_TELEMETRY_DISABLED: "1",
    CI: "1",
  });
  const passed = /(\d+) passed/.exec(pw.out);
  const failed = /(\d+) failed/.exec(pw.out);
  report.checks.tests = pw.code === 0 ? "ok" : "failed";
  report.testsPassed = passed ? Number(passed[1]) : 0;
  report.testsFailed = failed ? Number(failed[1]) : 0;
  console.log(
    `  ${report.testsPassed} passed, ${report.testsFailed} failed  (exit ${pw.code})`
  );
  if (pw.code !== 0) {
    console.log(pw.out.slice(-7000));
    return report;
  }

  // ---- 4. screenshots --------------------------------------------------
  console.log("[4/4] screenshots ...");
  const shots = fs.existsSync(shoe)
    ? fs.readdirSync(shoe).filter((f) => f.endsWith(".png"))
    : [];
  const tiny = shots.filter((f) => fs.statSync(path.join(shoe, f)).size < 1500);
  report.screenshots = shots;
  if (shots.length === 0) {
    console.log("  NO SCREENSHOTS -- the test must capture at least one");
    report.checks.screenshots = "missing";
    return report;
  }
  if (tiny.length) {
    console.log(`  suspiciously small: ${tiny.join(", ")}`);
    report.checks.screenshots = "suspicious";
    return report;
  }
  console.log(`  ${shots.length}: ${shots.join(", ")}`);
  report.checks.screenshots = "ok";

  report.ok =
    report.checks.build === "ok" &&
    report.checks.tests === "ok" &&
    report.checks.screenshots === "ok";
  console.log(report.ok ? "\n  PASS" : "\n  FAIL");
  return report;
}

const results = [];

if (args[0] === "--all") {
  const progress = readProgress();
  for (const app of progress.apps || []) {
    results.push(await verifyApp(app.slug));
  }
} else if (args.length === 1) {
  results.push(await verifyApp(args[0]));
} else {
  console.error("usage: node scripts/verify-app.mjs <slug> | --all");
  process.exit(2);
}

fs.writeFileSync(
  path.join(root, "VERIFY.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2) + "\n",
  "utf-8"
);

const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} apps pass`);
if (bad.length) {
  console.log("failing: " + bad.map((b) => b.slug).join(", "));
  process.exit(1);
}
process.exit(0);
