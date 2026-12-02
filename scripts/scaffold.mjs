#!/usr/bin/env node
/**
 * Scaffold shared boilerplate for an app, then get out of the way.
 *
 * Here is the honest problem this solves and does not solve.
 *
 * Thirty Next.js apps share an enormous amount of unavoidable repetition:
 * tsconfig, next.config, postcss config, tailwind config, playwright config,
 * Dockerfile, docker-compose, package.json shape. Writing those by hand 30 times
 * produces 30 chances to make the same typo, and nothing is learned by the
 * repetition.
 *
 * But the app itself -- the schema, the API routes, the UI, the tests -- is the
 * only part that matters, and generating those would produce 30 reskins of one
 * app. That is the failure mode of "30 projects in a repo" and it is worth
 * naming: the deliverable would be a number rather than 30 tools.
 *
 * So: boilerplate is generated and identical on purpose. `app/`, `lib/`, and
 * `tests/` are always written by hand per app.
 *
 *   node scripts/scaffold.mjs 01-notion-lite "Notion Lite" 3001
 */

import fs from "node:fs";
import path from "node:path";

const [, , slug, title, portArg] = process.argv;

if (!slug || !title || !portArg) {
  console.error("usage: node scripts/scaffold.mjs <slug> <title> <port>");
  process.exit(2);
}

const port = Number(portArg);
const dir = path.join(process.cwd(), "apps", slug);

if (fs.existsSync(path.join(dir, "package.json"))) {
  console.error(`refusing to overwrite an existing app at apps/${slug}`);
  process.exit(1);
}

fs.mkdirSync(dir, { recursive: true });
for (const sub of ["app", "lib", "components", "tests", "screenshots", "data"]) {
  fs.mkdirSync(path.join(dir, sub), { recursive: true });
}

const write = (rel, content) => {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  // newline: "\n" explicitly, so the same bytes are produced on every platform
  fs.writeFileSync(full, content, { encoding: "utf-8" });
};

// ---------------------------------------------------------------- package
write(
  "package.json",
  JSON.stringify(
    {
      name: `@openforge/${slug}`,
      version: "1.0.0",
      private: true,
      description: `${title} - a self-hosted open-source alternative, part of OpenForge-30`,
      scripts: {
        dev: `next dev -p ${port}`,
        build: "next build",
        start: `next start -p ${port}`,
        test: "playwright test",
        "test:install": "playwright install chromium",
      },
      dependencies: {
        next: "15.5.4",
        react: "19.1.0",
        "react-dom": "19.1.0",
        "better-sqlite3": "^12.11.1",
        "lucide-react": "^0.545.0",
      },
      devDependencies: {
        "@playwright/test": "^1.65.2",
        "@types/better-sqlite3": "^7.6.13",
        "@types/node": "^22.10.0",
        "@types/react": "^19.1.0",
        "@types/react-dom": "^19.1.0",
        autoprefixer: "^10.4.21",
        postcss: "^8.5.6",
        tailwindcss: "^3.4.18",
        typescript: "^5.9.3",
      },
    },
    null,
    2
  ) + "\n"
);

// ---------------------------------------------------------------- configs
write(
  "tsconfig.json",
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        lib: ["dom", "dom.iterable", "esnext"],
        allowJs: true,
        skipLibCheck: true,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        module: "esnext",
        moduleResolution: "bundler",
        resolveJsonModule: true,
        isolatedModules: true,
        jsx: "preserve",
        incremental: true,
        plugins: [{ name: "next" }],
        paths: { "@/*": ["./*"] },
      },
      include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
      exclude: ["node_modules"],
    },
    null,
    2
  ) + "\n"
);

write(
  "next.config.mjs",
  `/** @type {import('next').NextConfig} */
const nextConfig = {
  // better-sqlite3 is a native addon. Without this Next tries to bundle the
  // .node binary and the build succeeds while the server fails at runtime with
  // "Module did not self-register" -- a failure that looks like a code bug.
  serverExternalPackages: ["better-sqlite3"],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
`
);

write(
  "postcss.config.mjs",
  `export default {
  plugins: { tailwindcss: {}, autoprefixer: {} },
};
`
);

write(
  "tailwind.config.ts",
  `import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: "#0b0d12",
        panel: "#12151d",
        line: "#232936",
      },
    },
  },
  plugins: [],
};

export default config;
`
);

write(
  "next-env.d.ts",
  `/// <reference types="next" />
/// <reference types="next/image-types/global" />
`
);

// ---------------------------------------------------------------- playwright
write(
  "playwright.config.ts",
  `import { defineConfig, devices } from "@playwright/test";

// reuseExistingServer is false so a stale server from a previous run can never
// make a broken build look green. workers: 1 because every app shares one SQLite
// file, and parallel writers produce flaky tests that get blamed on the app.
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:${port}",
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx next start -p ${port}",
    url: "http://127.0.0.1:${port}",
    reuseExistingServer: false,
    timeout: 120000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
`
);

// ---------------------------------------------------------------- docker
write(
  "Dockerfile",
  `# syntax=docker/dockerfile:1
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json ./
# --ignore-scripts is deliberately NOT used: better-sqlite3 needs its install
# script to place the prebuilt .node binary.
RUN npm install --no-audit --no-fund

FROM node:24-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:24-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV DATA_DIR=/data
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/next.config.mjs ./next.config.mjs
COPY --from=builder /app/public ./public
RUN mkdir -p /data && useradd -m appuser && chown -R appuser:appuser /app /data
USER appuser
EXPOSE ${port}
VOLUME ["/data"]
CMD ["npx", "next", "start", "-p", "${port}", "-H", "0.0.0.0"]
`
);

write(
  "docker-compose.yml",
  `services:
  ${slug}:
    build: .
    ports:
      - "${port}:${port}"
    volumes:
      # the SQLite file lives on a volume so data survives 'docker compose down'
      - ${slug}-data:/data
    environment:
      - DATA_DIR=/data
    restart: unless-stopped

volumes:
  ${slug}-data:
`
);

write(
  ".dockerignore",
  `node_modules
.next
data
screenshots
test-results
*.log
`
);

write(
  ".gitignore",
  `node_modules
.next
data
test-results
playwright-report
*.log
next-env.d.ts
`
);

// ---------------------------------------------------------------- db helper
// Identical in every app because it is infrastructure, not business logic.
// The schema itself is always per-app and always hand-written.
write(
  "lib/db.ts",
  `import Database from "better-sqlite3";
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
      .prepare(\`PRAGMA table_info("\${table}")\`)
      .all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      d.exec(\`ALTER TABLE "\${table}" ADD COLUMN "\${column}" \${definition}\`);
    }
  }
}

const SCHEMA = \`
-- APP_SCHEMA --
\`;

const ADDED_COLUMNS: [string, string, string][] = [];

export function resetForTests(): void {
  if (process.env.NODE_ENV === "production" && !process.env.ALLOW_RESET) return;
  const d = db();
  const tables = d
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all() as { name: string }[];
  for (const t of tables) {
    if (t.name.startsWith("sqlite_")) continue;
    d.exec(\`DELETE FROM "\${t.name}"\`);
  }
}
`
);

write(
  "lib/api.ts",
  `import { NextResponse } from "next/server";

/**
 * Small shared helpers so every route returns the same error shape.
 *
 * A client (and an E2E test) should not have to know that this app returns
 * { error: string } in one route and a bare string in another.
 */
export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function notFound(message = "not found") {
  return NextResponse.json({ error: message }, { status: 404 });
}

export function ok<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

export async function readJson<T = unknown>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw new BadRequest("body must be valid JSON");
  }
}

export class BadRequest extends Error {}

export function handle(err: unknown) {
  if (err instanceof BadRequest) return badRequest(err.message);
  console.error(err);
  return NextResponse.json({ error: "internal error" }, { status: 500 });
}
`
);

write(
  "app/globals.css",
  `@tailwind base;
@tailwind components;
@tailwind utilities;

:root {
  color-scheme: dark;
}

html,
body {
  background: #0b0d12;
  color: #e6ebf5;
}

body {
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased;
}

/* A visible focus ring on every focusable thing, because a keyboard-first app
   that cannot be seen with the keyboard is not keyboard-first. */
:focus-visible {
  outline: 2px solid #4f9dff;
  outline-offset: 2px;
}
`
);

write(
  "app/layout.tsx",
  `import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: ${JSON.stringify(title)},
  description: ${JSON.stringify(title + " - self-hosted open source, part of OpenForge-30")},
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`
);

write(
  "public/.gitkeep",
  ""
);

write(
  "README.md",
  `# ${title}

Self-hosted open-source alternative. Part of [OpenForge-30](../../README.md).

## Run it

\`\`\`bash
npm install
npm run build
npm start
\`\`\`

Opens on http://localhost:${port}. The SQLite database is created automatically
in \`./data\` on first run — there is no migration step.

## Docker

\`\`\`bash
docker compose up --build
\`\`\`

Data persists in the \`${slug}-data\` volume.

## Tests

\`\`\`bash
npx playwright install chromium   # once
npm test
\`\`\`

## Files

| path | what |
|---|---|
| \`app/\` | pages and API routes |
| \`lib/db.ts\` | schema and connection |
| \`tests/e2e.spec.ts\` | end-to-end tests |
| \`screenshots/\` | captured from a real browser run |
`
);

console.log(`scaffolded apps/${slug}  (port ${port})`);
console.log("  generated: package.json tsconfig next.config postcss tailwind");
console.log("             playwright.config Dockerfile docker-compose");
console.log("             lib/db.ts lib/api.ts app/layout.tsx");
console.log("  YOU MUST NOW WRITE BY HAND:");
console.log("    lib/db.ts        -> replace -- APP_SCHEMA -- with the real tables");
console.log("    app/**           -> the actual pages and API routes");
console.log("    tests/e2e.spec.ts -> the actual tests");
