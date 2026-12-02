# OpenForge-30

**Thirty self-hosted replacements for tools you are currently renting.**

Every app in this repository runs on your machine, stores its data in a SQLite
file you can copy, and needs no account. Each one is a complete full-stack
application — schema, API, UI, tests — not a mockup.

The rule that shapes this whole project: **a build passing means nothing.** An app
is only listed as done here after its production build succeeds, a real browser
drives its real server through a Playwright suite that reloads the page and checks
the data is still there, and I have looked at a screenshot of it.

---

## Progress

| # | App | Replaces | Tests | Status |
|---:|---|---|---:|---|
| 01 | [Notion Lite](apps/01-notion-lite) | Notion | 9 | **done** |
| 02 | [Linear Lite](apps/02-linear-lite) | Linear | 10 | **done** |
| 03 | [Postman Lite](apps/03-postman-lite) | Postman | 12 | **done** |
| 04 | [Plausible Lite](apps/04-plausible-lite) | Plausible Analytics | 15 | **done** |
| 05 | [Uptime Kuma Lite](apps/05-uptime-kuma-lite) | Pingdom / Datadog | 17 | **done** |
| 06 | [Excalidraw Lite](apps/06-excalidraw-lite) | Miro | 14 | **done** |
| 07 | [Airtable Lite](apps/07-airtable-lite) | Airtable | 20 | **done** |
| 08 | [Calendly Lite](apps/08-calendly-lite) | Calendly | 18 | **done** |
| 09 | [Typeform Lite](apps/09-typeform-lite) | Typeform | 21 | **done** |
| 10 | [Bitwarden Lite](apps/10-bitwarden-lite) | 1Password | 17 | **done** |
| 11 | [Pastefy Lite](apps/11-pastefy-lite) | Pastebin | 19 | **done** |
| 12 | [Dub Lite](apps/12-dub-lite) | Bitly | 24 | **done** |
| 13 | [Canny Lite](apps/13-canny-lite) | Canny | 19 | **done** |
| 14 | Statuspage Lite | Atlassian Statuspage | — | pending |
| 15 | DocuSeal Lite | DocuSign | — | pending |
| 16 | Invoice Ninja Lite | FreshBooks | — | pending |
| 17 | Toggl Lite | Toggl Track | — | pending |
| 18 | Habitica Lite | Streaks | — | pending |
| 19 | RSS Reader Lite | Feedly | — | pending |
| 20 | [Raindrop Lite](apps/20-bookmark-raindrop-lite) | Raindrop.io | 23 | **done** |
| 21 | [Trello Lite](apps/21-kanban-trello-lite) | Trello | 24 | **done** |
| 22 | Outline Lite | Confluence | — | pending |
| 23 | StrawPoll Lite | StrawPoll | — | pending |
| 24 | [Splitwise Lite](apps/24-expense-splitwise-lite) | Splitwise | 29 | **done** |
| 25 | [JSON Playground Lite](apps/25-json-playground-lite) | DevUtils | 79 | **done** |
| 26 | [Mermaid Studio Lite](apps/26-mermaid-studio-lite) | Lucidchart | 47 | **done** |
| 27 | Headway Lite | Headway | — | pending |
| 28 | [Linktree Lite](apps/28-linktree-lite) | Linktree | 35 | **done** |
| 29 | Anki Lite | Anki Web | — | pending |
| 30 | Cron Monitor Lite | Healthchecks.io | — | pending |

`PROGRESS.json` is the machine-readable version of this table and is the source of
truth for which app to build next.

---

## Screenshots

Not yet — the first two land with app 01. A screenshot is only added after it was
captured by a real Playwright run and looked at.

---

## How each app is verified

Four gates, and an app is not in the table above until all four pass:

1. **`npm run build`** — zero errors, zero type errors.
2. **Server starts** and answers on its port.
3. **`npx playwright test`** — every test green. The suites do not check that a
   button exists; they create records, reload the page, and assert the record is
   still there. A test that passes against an empty database and fails the second
   time it runs is not a test.
4. **Screenshots exist** and are non-trivial, and I have inspected them.

`scripts/verify-app.mjs` runs all four for one app or all of them, and writes
`VERIFY.json`.

```bash
node scripts/verify-app.mjs 01-notion-lite
node scripts/verify-app.mjs --all
```

---

## The stack, and why

Deliberately uniform, so that time goes into the thirty products rather than into
thirty different build setups.

| layer | choice | reason |
|---|---|---|
| UI | Next.js 15 App Router | one framework, server and client in one tree |
| styling | Tailwind CSS 3 | no CSS files to keep in sync per app |
| icons | lucide-react | consistent, tree-shaken |
| data | SQLite via `better-sqlite3` | a real database, in one file, zero setup |
| tests | Playwright | a real browser, which is where UI bugs actually live |

`better-sqlite3` needs one specific setting, and getting it wrong produces a
build that succeeds and a server that dies at runtime:

```js
// next.config.mjs
serverExternalPackages: ["better-sqlite3"]
```

Schemas are created by `CREATE TABLE IF NOT EXISTS` on first access, so there is no
migration step to run and no way to start the app in a half-initialised state.

---

## Running one app

```bash
cd apps/01-notion-lite
npm install
npm run build
npm start                 # http://localhost:3001
```

The database file appears at `apps/01-notion-lite/data/app.db` on first request.

## Running one app in Docker

```bash
cd apps/01-notion-lite
docker compose up --build
```

Data lives in a named volume, so `docker compose down` does not delete it.

## Running the tests for one app

```bash
cd apps/01-notion-lite
npx playwright install chromium   # once, ~120 MB
npm test
```

---

## What this is not

- **Not a monorepo.** Each `apps/*` directory is self-contained with its own
  `package.json` and lockfile. That means thirty `npm install`s and thirty copies
  of React. It is a genuinely worse use of disk than a workspace, and it is the
  right trade here: any single app can be copied out and it still works, which is
  the entire point of "self-hosted".
- **Not production-hardened.** There is no auth layer on most apps, no rate
  limiting, no backup strategy. They are single-user tools bound to localhost.
  Deploying one to the public internet without adding authentication would expose
  your data.
- **Not thirty different architectures.** They share a stack on purpose. Variety
  here would signal that I got bored, not that the tools are better.

## A note on honesty

Every "done" in the table above is backed by a passing build, a passing browser
suite, and a screenshot I looked at. If something in this repository does not work,
that is a bug and I want it in the issue tracker — not smoothed over in a README.

## License

MIT.
