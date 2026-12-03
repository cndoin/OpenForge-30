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

**30/30 apps complete · 745 end-to-end tests · 30 builds verified.**

All thirty were rebuilt from the current tree at the end, not just at the moment each
was written: `node scripts/verify-all-builds.mjs` runs `npm run build` in every app and
fails if any of them does not report "Compiled successfully", or if any is missing its
Dockerfile, compose file, test suite or the `serverExternalPackages` setting that
`better-sqlite3` needs. That is the check that keeps the number above honest.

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
| 14 | [Statuspage Lite](apps/14-statuspage-lite) | Atlassian Statuspage | 25 | **done** |
| 15 | [DocuSeal Lite](apps/15-docuseal-lite) | DocuSign | 19 | **done** |
| 16 | [Invoice Ninja Lite](apps/16-invoice-ninja-lite) | FreshBooks | 33 | **done** |
| 17 | [Toggl Lite](apps/17-toggl-lite) | Toggl Track | 21 | **done** |
| 18 | [Habitica Lite](apps/18-habitica-lite) | Streaks | 20 | **done** |
| 19 | [RSS Reader Lite](apps/19-rss-reader-lite) | Feedly | 25 | **done** |
| 20 | [Raindrop Lite](apps/20-bookmark-raindrop-lite) | Raindrop.io | 23 | **done** |
| 21 | [Trello Lite](apps/21-kanban-trello-lite) | Trello | 24 | **done** |
| 22 | [Outline Lite](apps/22-wiki-outline-lite) | Confluence | 29 | **done** |
| 23 | [StrawPoll Lite](apps/23-poll-strawpoll-lite) | StrawPoll | 25 | **done** |
| 24 | [Splitwise Lite](apps/24-expense-splitwise-lite) | Splitwise | 29 | **done** |
| 25 | [JSON Playground Lite](apps/25-json-playground-lite) | DevUtils | 79 | **done** |
| 26 | [Mermaid Studio Lite](apps/26-mermaid-studio-lite) | Lucidchart | 47 | **done** |
| 27 | [Headway Lite](apps/27-changelog-headway-lite) | Headway | 32 | **done** |
| 28 | [Linktree Lite](apps/28-linktree-lite) | Linktree | 35 | **done** |
| 29 | [Anki Lite](apps/29-flashcards-anki-lite) | Anki Web | 35 | **done** |
| 30 | [Cron Monitor Lite](apps/30-cron-job-monitor-lite) | Healthchecks.io | 29 | **done** |


---

## Screenshots

Every app has two, captured by its own Playwright run at `apps/<slug>/screenshots/`.
They are not decoration: they are the only check that catches a class of defect the tests
structurally cannot, because a test asserts what it was told to assert. Looking at sixty
images found the sidebar that would not scroll, a status page reading "Major outage"
beside "100.00%", a board that forgot which board you were on after a reload, orphan
collections in a sidebar, and four grade buttons all labelled "1 day".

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

`scripts/verify-app.mjs` runs all four for one app and writes `VERIFY.json`.
`scripts/verify-all-builds.mjs` re-runs the build gate across all thirty from the
current tree — which is the check that matters after the fact, because a build that
compiled in October is not evidence about today.

```bash
node scripts/verify-app.mjs 01-notion-lite
node scripts/verify-all-builds.mjs        # rebuilds every app, exits non-zero on any failure
node scripts/lint-params.mjs              # scans every route for the Number(null) bug below
```

---

## What actually went wrong

Thirty apps is thirty chances to make the same mistake, and a few of these were found by a
test catching a bug I had already shipped. Recorded here because the failure modes are more
useful than the feature list.

**`Number(null) === 0`.** `Number(url.searchParams.get("id"))` returns `0`, not `NaN`, when
the parameter is absent — so a list endpoint silently takes its detail branch and returns
nothing, or a DELETE with no id deletes row 0. This shipped **five separate times** before I
wrote `scripts/lint-params.mjs`. That linter then found two bugs in apps already marked
done: a "clear all responses" endpoint that reported success while removing nothing, and a
delete that reported "no such subscriber" for a missing id. Both fixed; app 09 gained two
regression tests for it.

**Floats in money and schedules.** App 16 stores integer cents and rounds tax **once** on
the discounted base. App 24 splits integer cents by largest remainder and refuses to show a
settle-up plan while the ledger is unbalanced. App 29 stores SM-2 ease as an integer
percent, because a float ease factor drifts and a card's history stops being reproducible.

**Percentages that do not add to 100.** App 23 uses largest-remainder apportionment so seven
options with one vote each total 100% — computed to add up, not hoping it works out. The one
"failure" here was the *test's* arithmetic: `33.3 + 33.3 + 33.4` is not 100 in IEEE 754. The
test was wrong, the algorithm was right.

**A single-row constraint written backwards.** App 17 needed "at most one running timer",
and `CREATE UNIQUE INDEX ON entries(project_id) WHERE stopped_at IS NULL` gives one timer
*per project*. The partial unique index has to be on a constant: `ON entries((1)) WHERE
stopped_at IS NULL`.

**SSRF is a feature, not an edge case.** App 03 and app 19 both fetch user-supplied URLs.
Both refuse loopback, link-local and RFC1918 addresses, refuse non-http schemes, and do not
follow redirects. App 26 refuses unsupported diagram types **by name** rather than drawing
an empty box, and app 25 will not claim full JSON Schema support.

**Tests that pass for the wrong reason.** The recurring one: a test cleans up what it
explicitly created and forgets the side-effects the UI can display — accumulated boards in a
sidebar, orphan collections. The fix was a `purge()` helper covering every entity the UI can
render. There were also straightforwardly wrong assertions, and distinguishing "the product
is broken" from "my assertion is broken" is the actual work. Examples: a hand-counted byte
length off by two; `onerror=alert(1)` asserted absent from output where escaping had only
changed the angle brackets and correctly left the word; "one day ahead" asserted as 24
elapsed hours when the scheduler correctly operates on calendar dates.

**Escaping is not deleting.** Three separate times I expected markup to *disappear* when the
correct behaviour is that it survives as inert text. SVG and HTML escaping exists so hostile
input is rendered harmlessly, not removed.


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

## Related project

[**CortexDB**](https://github.com/cndoin/CortexDB) — a deterministic memory engine for AI
coding agents: bi-temporal invalidation, a 0.74 ms CSR PageRank solver, and an MCP server
eight tools wide. Same habit of measuring claims instead of asserting them.

## License

MIT.
