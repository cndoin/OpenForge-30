# JSON Playground Lite

Self-hosted open-source alternative. Part of [OpenForge-30](../../README.md).

## Run it

```bash
npm install
npm run build
npm start
```

Opens on http://localhost:3025. The SQLite database is created automatically
in `./data` on first run — there is no migration step.

## Docker

```bash
docker compose up --build
```

Data persists in the `25-json-playground-lite-data` volume.

## Tests

```bash
npx playwright install chromium   # once
npm test
```

## Files

| path | what |
|---|---|
| `app/` | pages and API routes |
| `lib/db.ts` | schema and connection |
| `tests/e2e.spec.ts` | end-to-end tests |
| `screenshots/` | captured from a real browser run |
