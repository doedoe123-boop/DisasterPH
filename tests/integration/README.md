# Integration suites

```sh
npm run test:integration             # all suites
npm run test:integration -- pagasa   # suites whose file name contains "pagasa"
```

Each `*-test.mjs` is a plain Node script (`node:assert`), run in its own process by `run.mjs` with `hooks.mjs` loaded. The suites import the app's TypeScript sources directly (Node strips the types, so **Node 22.18 or later** is needed). They exercise parsers, API routes, the scheduler and the SQL migrations end to end.

**No network, no real services:**
- **Agency pages:** saved copies in `fixtures/` (PHIVOLCS, PAGASA, NASA, GVP), dated in their file names.
- **Supabase:** replaced by `fake-supabase.mjs`, backed by PGlite (an in-process Postgres) loaded with the real `supabase/*.sql` migrations (`db.mjs`).
- **Web push:** replaced by `mock-web-push.mjs`.
- **Telegram:** a fake `fetch` inside the suite.
- **Time:** suites that depend on the date pin the clock to their fixture's date or move it forward instead of sleeping. Every suite also passes with the clock 400 days ahead.

| Area | Suites |
|---|---|
| Sources and parsers | `phivolcs`, `eq-bulletin`, `volcano`, `volcano-advisory`, `phivolcs-tsunami`, `pagasa`, `typhoon`, `pagasa-rain`, `pagasa-rain-format`, `quake-context`, `trust-fixes` |
| Scheduler, freshness, snapshot | `source-freshness`, `race`, `snapshot-db`, `db`, `map-phase3b` |
| API routes, request limits, push, Telegram | `route`, `body-limit`, `push`, `tsunami-push`, `telegram` |
| Places, areas, alerts | `area`, `region`, `saved-places`, `alerts`, `hotlines`, `time` |
| Map rules | `map-camera`, `map-phase1`, `map-phase1b`, `map-phase2a`, `map-phase2b`, `map-phase4`, `map-phase5`, `map-phase6`, `terrain` |

**Not here:** the browser suites (headless Edge against a running build). They need a local server and a browser, so they are not run in CI yet.

**Adding a suite:** name it `something-test.mjs`. Import app modules with `` import(new URL(ROOT_URL + "/src/...").href) ``, put saved pages under `fixtures/` with the date in the name, and log `PASS <what>` after each group of assertions.
