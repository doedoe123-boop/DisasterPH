# DisasterPH codebase audit (for DisasterPH 2.0)

**Date:** 2026-12-07 · **Commit audited:** `32595d0` (master, after QA PRs #60 to #63)
**Scope:** read-only assessment against `docs/mvp/DisasterPH_2.0_MVP_and_Map_Experience_Handover.md`. No code was changed.

Labels used below:
- **[Confirmed]**: read in the code at the file and line given.
- **[Observed]**: seen running (local production build, or the live site during earlier QA work).
- **[Assumption]**: inferred, not verified.
- **[Unknown]**: needs investigation.

Security findings are summarised only. CLAUDE.md asks that detailed findings stay out of the repository.

---

## 1. Overall assessment

DisasterPH is a **small, careful, single-purpose public information app**: about 23,300 lines of TypeScript in 145 files.

- **Core strength.** Its strongest asset is not code volume but discipline about data:
  - every value is either copied from an agency or labelled as computed (`docs/operations/computed-values.md`);
  - "none" is never claimed from a stale feed (`src/lib/source-freshness.ts`);
  - the camera never moves on a data refresh;
  - the Filipino text is marked for native review.
- **Where it is weak.** The weaknesses are mostly outside that core:
  - there are no user identities;
  - community reporting exists only as an API;
  - two pages (shelters, archive) have no real data source;
  - the in-repo test suite and CI are thin;
  - several of the largest files have grown too big.

**Verdict:** a good foundation for a *public awareness* product. It is **not yet** a foundation for a *multi-role community operations platform*, because it has no identity, no organisations, no audit trail and no review workflow. The 2.0 direction mostly needs **new foundations** (identity, persisted advisory records, a review workflow) rather than a rewrite. Nothing here justifies replacing the stack.

### The handover's description of the current app is partly out of date

| Handover says | Code says |
|---|---|
| "Carto Dark Matter basemap" | **OpenFreeMap** "dark" and "positron" styles [Confirmed `src/lib/mapbox.ts:22,25`]. The README still says Carto (`README.md:20,66`). |
| "In-memory TTL storage" | In-memory store **plus a Supabase snapshot shared across instances**, refreshed by an every-minute pg_cron job [Confirmed `src/lib/ingest/snapshot.ts`, `src/lib/ingest/scheduler.ts`, `supabase/005_incidents_snapshot.sql`]. The README is stale here too (`README.md:30,221`). |
| "Community reporting and moderator-related routes" | Routes and table exist; **there is no UI**. The submission panel, client hook and client were deleted in `926a1b5` (2026-11-23, "unused code"). The map is always given an empty list [Confirmed `src/components/disasterph/disasterph-command.tsx:615`]. |
| "Archive and evacuation-centre pages" | **Shelters:** demo data in development only; production shows "unavailable" [Confirmed `src/app/shelters/page.tsx:46-50,178`]. **Archive:** 5 hand-written events whose "official sources" are agency home pages, not documents [Confirmed `src/data/archive-events.ts:62-69`]. |
| "MapLibre GL JS" | Yes: `maplibre-gl` ^6.19 (the README says 5). |

---

## 2. Current architecture

```mermaid
flowchart LR
  subgraph Sources["Official and reference sources (scraped or API)"]
    PV[PHIVOLCS earthquakes, bulletins, volcanoes, tsunami]
    PG[PAGASA tropical cyclone, rainfall, basins]
    EO[NASA EONET]
    US[USGS: labelled fallback only]
  end
  subgraph Supa["Supabase (Postgres, no PostGIS)"]
    CRON[pg_cron + pg_net, every minute]
    SNAP[(incidents_snapshot: 1 row, jsonb)]
    REP[(community_reports)]
    PUSH[(push_subscriptions, push_sent)]
  end
  subgraph Vercel["Vercel Hobby (functions in iad1)"]
    R1["/api/cron/refresh"]
    R2["/api/cron/tsunami"]
    ING[ingest/*: parsers, scheduler, in-memory store]
    API["/api/incidents, /api/advisories, /api/source-status, /api/incidents/:id"]
    RAPI["/api/reports*, /api/moderator/session"]
    PAPI["/api/push/*"]
    PAGES["Pages: /, /pulse, /pulse/:id, /shelters, /archive"]
  end
  subgraph Browser
    UI[React UI + MapLibre, OpenFreeMap tiles]
    LS[(localStorage: saved places, prefs, incident cache)]
    SW[Service worker: offline page]
  end
  TG[Telegram channel]
  CRON --> R1 & R2
  R1 --> ING
  R2 --> ING
  ING --> PV & PG & EO & US
  ING <--> SNAP
  R2 --> PUSH
  R2 --> TG
  API --> ING
  PAGES --> API
  UI --> API
  UI --> LS
  RAPI --> REP
  PAPI --> PUSH
```

### Responsibilities

- **Ingestion** (`src/lib/ingest/`):
  - one parser per source;
  - `scheduler.ts` (559 lines) handles pacing, single-flight, snapshot sync and the USGS fallback;
  - `store.ts` holds the in-memory incident map and source health;
  - `snapshot.ts` reads and writes the Supabase row with a "newer only" guarded RPC.
- **Delivery:** server components render the first page from the snapshot, and the browser polls `/api/incidents` every minute (`src/hooks/use-incidents.ts`).
- **Map:**
  - `src/components/disasterph/mapbox-map.tsx` (1,577 lines);
  - layer builders in `src/lib/map-event-layers.ts`, `map-area-layers.ts`, `map-user-layers.ts`;
  - camera rules in `src/lib/map-camera.ts`.
- **Text:** `src/lib/i18n.ts` (1,475 lines, EN and FIL in one file).
- **Persistence:**
  - Supabase holds 4 tables (§5);
  - everything personal stays in the browser (§5).

---

## 3. Functionality confirmed in code

| Capability | Evidence | State |
|---|---|---|
| PHIVOLCS earthquake list, plus per-quake bulletin (intensities, damage and aftershock expectations) | `ingest/phivolcs.ts`, `ingest/phivolcs-eq-bulletin.ts` | Working [Observed] |
| PHIVOLCS volcano bulletins (alert level, danger-zone radius, hazards) and advisories | `ingest/phivolcs-volcano.ts` | Working [Observed] |
| PHIVOLCS tsunami information, checked every minute | `ingest/phivolcs-tsunami.ts`, `api/cron/tsunami/route.ts` | Working [Observed] |
| PAGASA tropical cyclone bulletins (signals, track) | `ingest/pagasa.ts` | Working [Observed] |
| PAGASA rainfall warnings, advisories and river basins, with provinces matched to PSGC | `ingest/pagasa-rain.ts`, `lib/geo/ph-provinces.ts` | Working [Observed] |
| NASA EONET (reference only, labelled) | `ingest/eonet.ts` | Working; see the defect in §6 |
| USGS as a labelled fallback when PHIVOLCS fails | `ingest/scheduler.ts:297-299,480` | Working [Confirmed] |
| Source health and freshness ("none" only when read in the last 15 minutes) | `lib/source-freshness.ts`, `/api/source-status` | Working |
| Snapshot shared across instances; no "older overwrites newer" | `ingest/snapshot.ts`, `supabase/005_*.sql` | Working [Observed] |
| Map: clustered quakes, volcano danger zones, typhoon tracks, rainfall province shading, legend, layers panel with source, update and limits notes, light and dark | `mapbox-map.tsx`, `map-*.ts`, `lib/layer-info.ts` | Working |
| Investigation panel: phone bottom sheet, desktop popover | `event-card.tsx`, `event-list.tsx` | Working |
| Saved places (browser only), proximity and "your area" matching, danger-zone inside / near-edge checks | `lib/saved-places.ts`, `lib/risk-summary.ts`, `lib/danger-zone.ts`, `lib/area.ts` | Working |
| In-browser alert centre; closed-tab tsunami push; Telegram channel | `hooks/use-alert-center.ts`, `lib/tsunami-push.ts`, `lib/telegram.ts` | Working (push needs VAPID env) |
| Offline: service worker, offline page, last data cached locally | `public/sw.js`, `public/offline.html`, `use-incidents.ts` | Working |
| EN and FIL | `lib/i18n.ts` | Working; FIL marked for native review |
| Community reports: submit / list / moderate API | `api/reports*`, `supabase/001,003` | **API only, no UI** |
| Moderator sign-in | `lib/moderator-auth.ts` | One shared `ADMIN_TOKEN`, no identities |
| Shelters | `app/shelters/page.tsx` | **No data** (demo in development only) |
| Archive | `data/archive-events.ts` | **5 static, hand-written events** |
| Search (place / barangay / address) | none (removed in `926a1b5`) | **Not implemented** |
| AI of any kind | no LLM dependency in `package.json` | **Not implemented** |

---

## 4. Strengths (keep these)

1. **Provenance discipline.**
   - Agency words are quoted, never paraphrased into instructions.
   - Computed values are documented with their basis (`docs/operations/computed-values.md`).
   - EONET and USGS are labelled as reference or fallback.
   - This is exactly the "information vs intelligence" principle in the handover, and it is already enforced in code.
2. **Failure honesty.** Stale or failed sources say "unavailable", never "none" (`source-freshness.ts`, `rainAreaStatus` in `map-area-layers.ts`).
3. **A serverless-correct ingestion design.** Since PR #60:
   - a durable shared snapshot;
   - per-source pacing from persisted `last_fetch_at`;
   - a guarded write (never older over newer);
   - an external every-minute trigger (`api/cron/refresh`).
   - This already answers the handover's §6 worry about per-instance memory and duplicate polling.
4. **Privacy by design.**
   - Saved places and location never leave the browser.
   - Push subscriptions carry regions, not coordinates.
5. **Small dependency surface:** 9 runtime dependencies, no paid or key-gated service.
6. **Locked-down database.** Every table has RLS on and anon/authenticated revoked; access goes only through server routes (`supabase/003`, `005`).
7. **A map that degrades.** There is an outline fallback when tiles fail (`lib/map-fallback.ts`), the map starts lazily, and terrain is opt-in.

---

## 5. Persistence: what lives where

| Data | Where | Durable? |
|---|---|---|
| Incidents, source health, tsunami info | Supabase `incidents_snapshot` (one row, jsonb about 19 KB stored) plus per-instance memory | Durable **latest state only**. There is no history: each refresh replaces the row. |
| Advisory text (agency records) | Inside incident `metadata` | **Not stored as separate records**: there are no versions, no hash and no history. |
| Community reports | `community_reports` | Durable. `reporter_name` is stored; no retention policy. |
| Push subscriptions, sent log | `push_subscriptions`, `push_sent` | Durable |
| Saved places, area, theme, locale, alert-centre state, notification prefs, incident cache | Browser `localStorage` (keys `disasterph-*`) | Per device, by design |
| Rate-limit counters | Process memory (`lib/rate-limit.ts:11`) | **Not durable, and per instance** |
| Moderator session | HMAC cookie signed with `ADMIN_TOKEN` | Stateless; rotating the token logs everyone out |

**PostGIS:** not enabled; no spatial types or indexes. Every spatial operation today runs in TypeScript on small data (81 provinces, 17 regions, a few hundred incidents).

---

## 6. Weaknesses and technical debt

Severity scale: **High** = blocks the 2.0 MVP or risks wrong public information; **Medium** = slows work or adds operational risk; **Low** = tidy-up.

| # | Severity | Finding | Evidence |
|---|---|---|---|
| W1 | High | **No user identities or roles.** Moderation is one shared token, and `moderated_by` is always the string "Moderator". A "human review" workflow (handover §4.1, §4.4) has no accountable reviewer to record. | `lib/moderator-auth.ts:20-23`; `api/reports/[id]/route.ts:11,45` |
| W2 | High | **No advisory records or history.** Agency text exists only inside the latest snapshot. An AI brief can't cite a stable source version, and a timeline or history view has nothing to read. | `ingest/store.ts`, `ingest/snapshot.ts` |
| W3 | High | **The repo's safety net is thin.** 52 Vitest tests in 6 files; no API-route tests; **no CI** (`.github/workflows` absent). About 40 browser and integration suites exist but live *outside* the repo (a private folder), so other contributors can't run them. | `tests/`, missing `.github/` |
| W4 | Medium | **Community reporting is half a feature.** API and table exist; UI deleted; moderation hard-deletes rows (no audit); no photo support. | `926a1b5`; `api/reports/[id]/route.ts:86` |
| W5 | Medium | **Scraping fragility.** PAGASA and PHIVOLCS are HTML and PDF scrapes. PHIVOLCS runs a WAF, and its TLS chain needs a pinned intermediate (valid until 2029-06-23). Any layout change silently degrades a source, though it then shows as unavailable. | `ingest/https-text.ts` header; parsers |
| W6 | Medium | **Oversized files:** `mapbox-map.tsx` 1,577 lines (and misnamed: it is MapLibre); `i18n.ts` 1,475; `disasterph-command.tsx` 690; `pagasa-rain.ts` 643. Changes there are slow to review. | `wc -l` |
| W7 | Medium | **Shelters and archive pages promise more than exists.** Shelters has no data source; archive cites agency home pages rather than the documents behind its figures. | `app/shelters/page.tsx:46-50`; `data/archive-events.ts:62-69` |
| W8 | Medium | **Function region and data region.** Vercel functions run in `iad1` (US East) while every source is in the Philippines. The Supabase region is still unknown. Each cross-Pacific hop adds latency to the cron and first load. | `x-vercel-id` observed `sin1::iad1`; [Unknown] Supabase region |
| W9 | Low | **EONET category defect:** an unknown category becomes `"flood"`, so a dust, haze or sea-ice event would show as a flood. | `ingest/eonet.ts:67` |
| W10 | Low | **Stale README** (basemap, storage, MapLibre version, polling). | `README.md:20,30,66,221` |
| W11 | Low | **Dead plumbing:** the community-report props on the map, and `/api/advisories` (no UI reads it since `926a1b5`). | `disasterph-command.tsx:615`; `api/advisories/route.ts` |

### Scalability

Read traffic is cheap: one snapshot row, small JSON, so it scales with Vercel. The real limits are elsewhere:

1. **Vercel Hobby.** Its terms are for non-commercial use, and it has function-duration and invocation limits. A barangay or LGU deployment would need Pro, or another host [Assumption about intended use].
2. **One-row snapshot.** It is fine for the latest state, but cannot answer "what was the warning at 2 pm?"
3. **Per-instance rate limiting** doesn't hold under concurrency.
4. **Scraping rate.** Already paced: tsunami every minute, the rest every 3 minutes.

None of these needs Redis or microservices.

---

## 7. Security and production readiness (summary)

| Area | State |
|---|---|
| Secrets | Server-only env vars (service role, `ADMIN_TOKEN`, VAPID private key, `CRON_SECRET`, Telegram). Nothing secret is shipped to the browser. Good. |
| Database access | RLS on every table, anon/authenticated revoked, service role only on the server. Good. |
| Authorisation | Cron and push dispatch use a bearer secret. Moderation uses one shared token (W1). There are no per-user permissions, because there are no users. |
| Validation | Report submission validates category, coordinates and lengths, plus a honeypot. Push subscription endpoints are validated against an allowlist (`lib/push-destination.ts`). Request bodies are size-limited (`lib/read-limited-body.ts`). |
| Rate limiting | In memory, per instance: **ineffective on serverless**. Keyed on a forwarded-IP header, whose trustworthiness depends on the platform [Unknown: verify Vercel's handling]. |
| HTTP security headers | No CSP or frame-ancestors policy configured (`next.config.ts`; one route sets its own). |
| Uploads | **None exist.** Adding photo evidence brings new risks: storage, size and type limits, stripping EXIF location data, harmful-content review, retention. |
| Audit trail | None. Moderation decisions overwrite; deletes are hard deletes. |
| Personal data | `reporter_name` is stored with no retention or deletion policy. |
| AI (future) | Scraped agency pages would become model input, so **prompt injection** and **unsupported claims** must be designed for (see the implementation plan). |

No exploitable vulnerability that needs urgent action was found in the current routes. These risks become material **when** the planned features (accounts, uploads, AI, public reports) are added.

---

## 8. What not to touch

- **The ingestion parsers and the snapshot design.** They work, are tuned to the agencies' real pages, and fail honestly.
- **The provenance and freshness rules** (`source-freshness.ts`, `computed-values.md` conventions).
- **The camera rule:** move only on a user action.
- **Browser-only saved places.**
- **MapLibre plus OpenFreeMap** (see `DISASTERPH_MAP_ASSESSMENT.md`).
