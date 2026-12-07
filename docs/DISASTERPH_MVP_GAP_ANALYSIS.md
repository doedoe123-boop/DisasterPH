# DisasterPH 2.0: MVP gap analysis

**Date:** 2026-12-07 · **Commit:** `32595d0` · Compares the handover (`docs/mvp/DisasterPH_2.0_MVP_and_Map_Experience_Handover.md`) with the code.

**Status values:**
- **Done**: already implemented.
- **Partial**: partly implemented.
- **Missing**: not implemented.
- **Investigate**: needs investigation before it can be judged.

Evidence paths are relative to `src/` unless noted.

## 4.1 AI Situation Intelligence

| Requirement | Status | Evidence / note |
|---|---|---|
| Server-side module analysing official advisories | Missing | No LLM dependency or route. |
| `SituationBrief` output | Missing | — |
| Extract only source-supported information | Partial (non-AI) | Parsers already extract structured fields from the agency text (levels, provinces, signals, radius, expectations), deterministically. This is the best grounding input for any AI step. |
| Preserve source URL, agency, publication time | Partial | Every incident carries `source`, `source_url`, `issued`/`updated_at`. There is no separate stored advisory record (audit W2). |
| Identify uncertainty and missing information | Partial (non-AI) | Freshness rules and "not stated" handling exist; nothing produces a per-brief uncertainty list. |
| Schema-validated model output | Missing | No `zod`; validation today is hand-written. |
| Provider credentials on the server | Done (pattern) | All secrets are server-only already. |
| Rate limits, cost controls, caching | Missing | The existing rate limiter is per instance (audit §7). |
| Skip unchanged source versions | Partial | The bulletin loader skips already-loaded bulletins (`ingest/phivolcs-eq-bulletin.ts` `eq_bulletin_loaded`); nothing general such as a content hash per advisory. |
| Scraped content treated as untrusted | Partial | Parsers whitelist fields, and React escapes text. There is no prompt-injection handling (no AI yet). |
| AI briefs stored apart from agency records | Missing | Neither kind is stored as records yet. |
| Draft by default, human review before publishing | Missing | No reviewer identities (audit W1). |

## 4.2 Intelligence dashboard (`/intelligence`)

| Requirement | Status | Evidence / note |
|---|---|---|
| Situation overview | Partial | The status line and "Nationwide, official data" summary (`lib/status-strip.ts`), plus counters on `/`. |
| Latest situation briefs | Missing | — |
| Active official advisories | Done | Feed, `/pulse`, cards with agency text; `/api/advisories` exists but no UI reads it. |
| Mentioned or relevant areas | Partial | Provinces named by PAGASA are matched and shaded; regions for wind signals; "your area" matching (`lib/area.ts`). |
| Source references and timestamps | Done | Card, sources line, `/pulse/[id]`. |
| Preparedness information | Partial | `lib/prep-guidance.ts`: our own text with no citations (flagged in `docs/operations/computed-values.md`). |
| Generation and review status | Missing | — |
| Inspect the evidence behind a brief | Missing | — |

## 4.3 Geographic intelligence

| Requirement | Status | Evidence / note |
|---|---|---|
| Locations named by an official source | Done | Rainfall provinces (`ingest/pagasa-rain.ts` `province_psgcs`), tsunami coastal provinces, wind-signal regions. |
| Official impact areas or polygons | Partial | Volcano danger-zone circles (radius from the bulletin); PAGASA provinces shaded. No official polygons are consumed (PAGASA and PHIVOLCS publish text, not GIS layers) [Investigate: NOAH / GeoRiskPH services]. |
| Nearby incidents | Done | Proximity to saved places (`lib/risk-summary.ts`, `lib/danger-zone.ts`), explicitly *not* labelled as "affected". |
| Community observations on the map | Missing | The map receives `communityReports={[]}` (`components/disasterph/disasterph-command.tsx:615`). |
| Moderator-verified reports on the map | Missing | Same. |
| No distance radius treated as proof of impact | Done (principle) | Saved-place lines state distance only and end with "This is not a safety confirmation." |

## 4.4 Community reporting and verification

| Requirement | Status | Evidence / note |
|---|---|---|
| Category and description | Partial | API and table (`api/reports/route.ts`, `supabase/001`). No UI. |
| Location or coordinates | Partial | API with a Philippines geofence. No UI. |
| Optional photo evidence | Missing | No storage, no upload route. |
| Submission timestamp | Done | `created_at`. |
| Pending / under review / verified / rejected | Partial | `pending`, `approved` and `rejected` only; there is no `under_review`. |
| Moderator decision and timestamp | Partial | `moderated_at` and `moderation_reason`; `moderated_by` is always "Moderator". |
| Verification history and audit trail | Missing | Decisions overwrite; delete is a hard delete. |
| Role- and organisation-scoped authorisation | Missing | One shared `ADMIN_TOKEN`. |
| Reports never become official advisories | Done (by structure) | Separate table and route; never merged into the incidents. Must stay true in the UI. |

## 4.5 Public safety experience

| Requirement | Status | Evidence / note |
|---|---|---|
| Hazard-specific information | Done | Per-hazard cards; agency what-to-do text quoted. |
| Filipino and English | Done | `lib/i18n.ts`; Filipino awaiting native review. |
| Clear action prioritisation | Partial | "What to do" quotes the agency where available; our tips are uncited. |
| Links to official sources | Done | Every card and `/pulse/[id]`. |
| General guidance vs official instructions | Partial | Agency text is labelled ("PAGASA advises:"); `prep-guidance.ts` tips are not labelled as ours everywhere [Investigate]. |
| Saved places | Done | Browser only; backup and restore; undo on delete. |

## 5 Map experience

| Requirement | Status | Evidence / note |
|---|---|---|
| Search: region / province / city | Partial | Region dropdown and "use my location"; town search only inside the saved-place form (`ph-towns.json`). |
| Search: barangay / address | Missing | No barangay data; no geocoder. |
| Suggestions, ambiguous names | Partial | Town matching in the saved-place form only. |
| Basemaps: street, light, dark | Done | OpenFreeMap positron (day) and dark (night). |
| Basemaps: satellite, topographic | Missing / Investigate | No licensed free imagery source chosen; terrain (DEM) is opt-in by env (`lib/terrain.ts`), with no provider configured. |
| Layer manager with source, update time, type, limits | Done | Layers panel with an info row per layer (`components/disasterph/map-toolbar.tsx`, `lib/layer-info.ts`). |
| Investigate: incident detail panel | Done | Phone bottom sheet, desktop popover (`event-card.tsx`). |
| Related advisories, nearby reports | Partial | Related advisories through the same source; no reports. |
| Assess: official vs community vs verified, visually distinct | Missing | No community layer. |
| Respond: verified evacuation centres | Missing | No data source (shelters page shows "unavailable"). |
| Routing | Missing; recommend defer | Needs road-closure data that doesn't exist publicly. |
| Monitor: date filters | Partial | Earthquake time chips (1 hour to 7 days); 10-day window. |
| Monitor: timeline / history | Missing | No stored history (audit W2). |
| Layers: earthquakes, cyclones, flood info, volcanoes | Done | — |
| Layers: landslides, wildfires | Partial | EONET only (rare, reference). |
| Layer: administrative boundaries | Partial | Regions and provinces (faeldon/philippines-json-maps, MIT); no municipalities or barangays drawn. |
| Clustering | Done | Earthquakes (`lib/map-event-layers.ts:344-347`). |
| Viewport-aware loading, vector tiles | Missing (not needed yet) | Data is about 70 KB JSON; the province GeoJSON is 188 KB (57 KB gzip), loaded lazily. |
| Listener cleanup, no React updates while panning | Done | Refs for long-lived handlers; effects clean up [Confirmed in `mapbox-map.tsx`]. |
| Mobile, low bandwidth, touch, accessible states | Done | 44 px targets, `aria-pressed`, reduced motion, offline cache; checked at 360 and 390 px. |

## 5.4 / 6 Geospatial and persistence

| Requirement | Status | Evidence / note |
|---|---|---|
| Spatial queries in the database | Missing | No PostGIS (not needed yet; see the map assessment). |
| Point-in-polygon, area matching | Done (client side) | `lib/geo/ph-regions.ts` `locateRegion`; province matching by PSGC. |
| Durable scheduled ingestion | Done | pg_cron to `/api/cron/refresh` and `/api/cron/tsunami`; snapshot (`supabase/005`). |
| Entities: advisories, situation_briefs, situation_sources, report_verifications, organizations, organization_members, audit_logs, evacuation_centers | Missing | Only `community_reports`, `push_*` and `incidents_snapshot` exist. |

## 7 Information architecture and roles

| Requirement | Status | Evidence / note |
|---|---|---|
| Command Center | Done | `/`. |
| Intelligence | Missing | — |
| Live Map | Done | `/` (map-first). |
| Community Operations | Missing | API only. |
| Public Safety | Partial | Saved places, hotlines, `/pulse`; shelters without data. |
| Role-aware navigation, enforced on the server | Missing | No roles. |

## 9 Acceptance criteria readiness

| Criterion | Today |
|---|---|
| Existing ingestion still works | Yes, verified live. |
| Lint, tsc, build, tests pass | Yes (run locally; **no CI enforces it**). |
| Critical logic has tests | Partial: 52 in-repo unit tests; most integration tests are outside the repo. |
| Mobile usability checked | Yes, for current features. |
| Known limitations documented | Partial: `computed-values.md` is thorough; the README is stale. |
