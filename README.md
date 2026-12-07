# DisasterPH

**Disaster information for the Philippines, map first, from official sources.**

DisasterPH shows what PHIVOLCS and PAGASA have published (earthquakes, volcanoes, tsunami information, tropical cyclones, rainfall warnings and river basins) on one map, in English and Filipino. It helps people check the places they care about.

**Principles:**
- Official words are quoted with their source.
- Anything DisasterPH computes is labelled, and documented in [`docs/operations/computed-values.md`](docs/operations/computed-values.md).
- A source that could not be read recently is shown as *unavailable*, never as "nothing happening".

**Stack:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, MapLibre GL JS 6 with OpenFreeMap tiles, Supabase (Postgres), Web Push. Hosted on Vercel.

---

## What it does

- **Map.**
  - Earthquakes (clustered), volcano alert levels with Permanent Danger Zone circles, tropical cyclone tracks, and provinces under PAGASA rainfall warnings.
  - A legend, and a layers panel that gives each layer's source, update cadence and limits.
  - Light and dark styles; an outline map if the tiles can't load.
  - The camera moves only when the person asks.
- **Event card.** Bottom sheet on phones, popover beside the marker on desktop. It shows the agency's own text: alert level, hazards, "should not be allowed", reported intensity, PHIVOLCS's damage and aftershock expectations, and PAGASA's advice. Each card links to the source.
- **Your area and saved places.** Pick a region or use your location. Saved places stay in the browser (backup and restore as a file). For each place the card shows nearby events, inside / near the edge / outside a volcano danger zone, and wind-signal regions, without ever saying a place is safe.
- **Alerts.**
  - In-page alerts for your area.
  - Closed-tab Web Push for PHIVOLCS tsunami warnings and advisories.
  - A Telegram channel that relays the same tsunami bulletins.
- **Works offline.** The service worker keeps the app shell, the last data and the outline map.
- **`/pulse`.** A list of alerts and a shareable page per event (with link previews).
- **Community reports.** API only: submit, approved-only public list, moderation behind a server-verified moderator session. There is no reporting UI at the moment.

## Data sources

| Source | What | How |
|---|---|---|
| PHIVOLCS | Earthquakes and their bulletins (intensities, expectations, epicentre map), volcano bulletins and advisories, tsunami information | HTML pages, scraped (`src/lib/ingest/phivolcs*.ts`) |
| PAGASA | Tropical cyclone bulletins, rainfall warnings and advisories, river basin status | HTML pages, scraped (`pagasa.ts`, `pagasa-rain.ts`) |
| NASA EONET | Reference events (labelled; not Philippine advisories) | Public API (`eonet.ts`) |
| USGS | Earthquakes, only while PHIVOLCS can't be read (labelled) | Public API (`usgs.ts`) |

**Freshness:**
- A Supabase `pg_cron` job calls `/api/cron/refresh` every minute.
- Each source is fetched when it is due: tsunami information every minute, the rest every 3 minutes.
- The result is saved as a snapshot in Supabase (`incidents_snapshot`), so every serverless instance answers from the same data.
- Pages poll every minute.
- A source counts as current only if it was read successfully in the last 15 minutes.
- Details: [`docs/operations/data-snapshot.md`](docs/operations/data-snapshot.md).

## Getting started

```bash
npm ci
npm run dev            # http://localhost:3000
```

No keys are needed for local development. Without Supabase variables the app scrapes the sources itself, keeps data in memory and uses in-memory rate limits.

| Variable | Needed for |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Snapshot, community reports, push subscriptions, shared rate limits (server only) |
| `CRON_SECRET` (32+ characters) | The every-minute cron routes (`/api/cron/refresh`, `/api/cron/tsunami`) |
| `PUSH_DISPATCH_SECRET` (32+ characters) | `/api/push/dispatch` (sends a message of the caller's choosing; kept separate from `CRON_SECRET`) |
| `ADMIN_TOKEN` (32+ characters) | Moderator sign-in |
| `RATE_LIMIT_SECRET` (32+ characters, optional) | Key for the shared rate-limit hashes; without it the service-role key is used. Changing it only resets the counters |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NEXT_PUBLIC_BACKGROUND_PUSH` | Closed-tab Web Push ([`docs/operations/background-push.md`](docs/operations/background-push.md)) |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID` | Telegram relay of tsunami bulletins |
| `NEXT_PUBLIC_TERRAIN_DEM_*` | Optional 3D terrain (`src/lib/terrain.ts`) |

Secrets stay on the server; never put them in `NEXT_PUBLIC_*` variables.

**Database:** run the SQL files in `supabase/` in order (Supabase SQL editor). They are safe to re-run. Every table is server-only: RLS on, no access for the anon or authenticated roles.

## Checks

```bash
npm run lint
npx tsc --noEmit
npm test                  # unit tests (Vitest, tests/**/*.test.ts)
npm run test:integration  # integration suites (tests/integration, saved fixtures, no network)
npm run build
```

CI (`.github/workflows/ci.yml`) runs all of these on every pull request.

## Project layout

```
src/
  app/                 pages (/, /pulse, /pulse/[id], /archive, /shelters) and API routes
    api/incidents      incidents, one incident, source status, advisories
    api/cron           every-minute refresh and tsunami check (CRON_SECRET)
    api/reports        community reports and moderation
    api/push           Web Push subscriptions and dispatch
    api/quake-map      relay for PHIVOLCS epicentre map images
  components/disasterph  UI: page shell, map, cards, lists, panels
  hooks/               data polling, saved places, area, locale, theme
  lib/
    ingest/            source parsers, scheduler, store, snapshot
    geo/               region and province lookup (PSGC)
    map-*.ts           map layers, camera rules, panels
    i18n.ts            English and Filipino text
  data/                region, province and town data (see LICENSE file)
supabase/              SQL migrations (001 to 006)
tests/                 unit tests; tests/integration for the integration suites
docs/                  operations notes, audit and plans
scripts/               build scripts for the boundary data
```

## Documentation

- [`docs/operations/computed-values.md`](docs/operations/computed-values.md): everything DisasterPH computes, and on what basis.
- [`docs/operations/data-snapshot.md`](docs/operations/data-snapshot.md): ingestion, snapshot and cron.
- [`docs/operations/background-push.md`](docs/operations/background-push.md): Web Push setup.
- [`docs/DISASTERPH_AUDIT.md`](docs/DISASTERPH_AUDIT.md) and [`docs/DISASTERPH_IMPLEMENTATION_PLAN.md`](docs/DISASTERPH_IMPLEMENTATION_PLAN.md): the current audit and plan.

## Limits

- PAGASA and PHIVOLCS publish web pages, not data feeds. A change to their pages can stop a source until the parser is updated; the source then shows as unavailable.
- No evacuation-centre data source yet, so `/shelters` is not in the navigation and shows "unavailable".
- `/archive` is hidden (returns "not found") until each figure in it cites its source document.
- Filipino text is awaiting review by a native speaker.

## License

Private, not yet licensed for distribution. Boundary data: faeldon/philippines-json-maps (MIT, see `src/data/ph-regions.LICENSE.txt`).
