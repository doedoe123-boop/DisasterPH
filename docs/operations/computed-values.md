# Values DisasterPH computes itself

Everything a visitor sees is either **copied from an agency** (PHIVOLCS, PAGASA,
NASA EONET, USGS) or **computed by DisasterPH**. This list covers the second
kind: what we compute, from what, where in the code, and what it is based on.
Review it whenever a rule changes. Last reviewed: 2026-12-07 (EONET events with no matching type are left out).

Legend for "Basis":
- **Official**: follows a published agency rule or table (source linked).
- **Ours**: a DisasterPH design choice. Not an agency rule; must never be
  presented as one.

## Severity (the Info / Watch / Warning / Critical label, marker size and ring)

Every event gets one of four severity labels. They are **ours**: no agency
uses these four words. They exist to sort and colour events consistently.

| Source | Rule | Code | Basis |
|---|---|---|---|
| PHIVOLCS earthquakes | M >= 6.5 Critical, >= 5.0 Warning, >= 4.0 Watch, else Info | `src/lib/ingest/phivolcs.ts` `magToSeverity` | Ours (magnitude bands) |
| USGS earthquakes (fallback) | Same as PHIVOLCS | `src/lib/ingest/usgs.ts` `magToSeverity` | Ours |
| EONET earthquakes | Same bands | `src/lib/ingest/eonet.ts` `deriveSeverity` | Ours |
| EONET storms | wind >= 100 kt Critical, >= 64 Warning, >= 34 Watch | `src/lib/ingest/eonet.ts` `deriveSeverity` | Ours (34/64 kt match common storm-strength cut-offs) |
| EONET other | Watch | same | Ours |
| EONET event types | Floods, wildfires, volcanoes, earthquakes, landslides, and severe storms (shown as tropical cyclones) only. Events in any other EONET category (dust and haze, sea and lake ice, man-made, drought, and categories added later) are left out, not shown under another label | `src/lib/ingest/eonet.ts` `eonetEventType` | Ours |
| PHIVOLCS tsunami bulletins | Heading with "WARNING" Critical, with "ADVISORY" Warning, any other heading besides "NO TSUNAMI THREAT" Watch; "NO TSUNAMI THREAT" makes no event (shown on the earthquake's card) | `src/lib/ingest/phivolcs-tsunami.ts` `kindOf`, `tsunamiIncidents` | Ours, mapped from PHIVOLCS's heading (shown verbatim) |
| PHIVOLCS volcanoes | Alert Level >= 4 Critical, 3 Warning, 2 Watch, 1 Info | `src/lib/ingest/phivolcs-volcano.ts` `volcanoSeverity` | Ours, mapped from the official Alert Level (which is shown alongside) |
| PAGASA tropical cyclones | Highest wind signal >= 3 Critical, 2 Warning, 1 Watch, none Info | `src/lib/ingest/pagasa.ts` `tcSeverity` | Ours, mapped from the official Wind Signal (shown alongside) |
| PAGASA Heavy Rainfall Warnings | RED warning level Critical, ORANGE Warning, YELLOW Watch; Rainfall Advisory Info | `src/lib/ingest/pagasa-rain.ts` `LEVEL_SEVERITY` | Ours, mapped from the official warning level (shown alongside) |
| PAGASA river basin status | A status containing "Warning" Warning; any other status besides "Non-Flood Watch" (e.g. "Flood Watch") Watch | `pagasa-rain.ts` `basinIncidents` | Ours, mapped from the official status (shown verbatim) |

## Place and region

| Value | How | Code | Basis |
|---|---|---|---|
| Region of an event ("Western Visayas") | Point-in-polygon on simplified region outlines (about 1 km accuracy) | `src/lib/geo/ph-regions.ts` `locateRegion`, `src/lib/ingest/regions.ts` | Ours, outlines from faeldon/philippines-json-maps (MIT) |
| "Offshore" / nearest region | Outside every outline: nearest region boundary within 100 km (`NEAR_KM`) | same | Ours. The outlines are simplified, so points just off the coast may count as inland and vice versa |
| Earthquake location text ("012 km S 49° E of Valderrama (Antique)") | Copied verbatim into the description and `metadata.source_place` | `phivolcs.ts` | Official (PHIVOLCS) |
| Earthquake title ("M5.1 · Valderrama, Antique (12 km SE)") | Place and province copied from the agency text; quadrant bearing (S 49° E) rounded to 8 compass points (SE); raw text used when the pattern doesn't match | `src/lib/quake-place.ts` | Official place, our rounding of the bearing |
| Volcano province | Copied from the bulletin | `phivolcs-volcano.ts` | Official |
| Provinces under a wind signal | Copied from the PAGASA bulletin; matched to our province list | `pagasa.ts` `findProvinces` | Official text, our matching |
| "Areas named in the bulletin" (event page) | Wind-signal provinces or the volcano province only | `src/app/pulse/[id]/page.tsx` `bulletinAreas` | Official |
| Felt intensities by place | Copied from the PHIVOLCS bulletin; ALL-CAPS province names turned to title case | `src/lib/ingest/phivolcs-eq-bulletin.ts` | Official |
| Which bulletins are read in the background | M4.0+ PHIVOLCS earthquakes, newest first, at most 12 new per 3-minute refresh, 3 at a time, waiting at most 2.5 s (slower ones are merged on the next refresh); cached by URL, failures retried after 5 minutes | `src/lib/ingest/phivolcs-eq-bulletin.ts` `enrichQuakesWithBulletins` | Ours (scheduling); content official |
| Nearest town for "Use my current location" | Nearest of 1,642 town points within 30 km | `src/components/disasterph/saved-places-panel.tsx` | Ours, town points from faeldon/philippines-json-maps |

## Saved places and "your area"

| Value | How | Code | Basis |
|---|---|---|---|
| Event "near" a place | Within a radius per hazard type (earthquake 160 km, typhoon 320, flood 110, volcano 140, landslide 85, wildfire 90), cut to 70% for Watch and 40% for Info; or same region (not for Info); or the place's region is under the typhoon's wind signal | `src/lib/risk-summary.ts` `hazardRadiusKm`, `effectiveRadiusForIncident`, `incidentMatchesPlace` | Ours. Radii are not agency figures. The wording says "near", never "affected" or "safe" |
| "Highest" severity near a place | Highest of the matched events' severity labels | `risk-summary.ts` | Ours |
| Area summary counts ("47 recent events in or near …", "3 at warning level or higher") | Count of matched events in the last 10 days | `src/components/disasterph/area-bar.tsx`, `disasterph-command.tsx` | Ours |
| Event order when places are saved | severity × 10 + nearness (linear to 0 at 200 km) | `src/lib/incidents.ts` `priorityScore` | Ours |
| Stored coordinates | Rounded to 2 decimals (about 1 km) | `src/lib/saved-places.ts` `roundCoord` | Ours (privacy) |
| Saved place inside / near the edge / outside a volcano danger zone (event card) | Straight-line (haversine) distance from the volcano's point to the saved place, compared with the PHIVOLCS Permanent Danger Zone radius. Within 1.5 km of the edge either way is "near the edge" (saved points are rounded to about 1 km); no verdict when the bulletin gives no radius, only the distance. Places over 50 km away are not listed; at most 5, nearest first. Computed in the browser; places never leave it | `src/lib/danger-zone.ts` `placeChecks`, `EDGE_MARGIN_KM`, `VOLCANO_PLACE_KM` | Official radius; distance, edge margin and cut-off ours |
| Saved place distance from an earthquake (event card) | Haversine distance from the PHIVOLCS epicentre, rounded to whole km (minimum 1); only places within 100 km | `src/lib/danger-zone.ts` `QUAKE_PLACE_KM` | Official epicentre; distance and cut-off ours. No felt or not-felt verdict |
| Saved place under a cyclone's wind signal (event card) | The place's region appears in the PAGASA signal regions for that cyclone | `src/lib/danger-zone.ts` (uses `regionForMatching`) | Official signal regions; region lookup ours |
| "This is not a safety confirmation." | Fixed text ending every saved-place section; inside or near the edge also quotes the bulletin's own Permanent Danger Zone line and says to contact the people there and follow the local DRRMO | `src/components/disasterph/event-card.tsx` `SavedPlaceLines` | Quote official; the rest ours (product wording) |
| "All my saved places" (area, and the map's "My places") | Events that match any saved place by the same rule as one saved place (radius, region or wind signal above) | `src/lib/area.ts` `incidentInArea` | Ours (same rule as saved-place alerts) |
| Region from "Use my location" | The device's position reduced to its region in the browser; flagged so it is never written into a shareable link | `src/components/disasterph/area-bar.tsx`, `src/lib/area.ts` (`fromLocation`) | Ours (privacy) |
| "Show my location" dot and circle | The browser's position and its reported accuracy radius, drawn between 50 m and 50 km; kept in page memory only (not stored, not sent, not in the URL) | `src/lib/map-user-layers.ts` | Device-reported; drawing ours |

## Time and freshness

| Value | How | Code | Basis |
|---|---|---|---|
| Shown times | Converted to Philippine time, always with the date ("Nov 25, 2026, 7:29 AM PHT") | `src/lib/event-time.ts`, `src/lib/incidents.ts` | Ours (formatting) |
| Volcano bulletin date | Shown as a date only ("Bulletin of Nov 25, 2026"); stored time is midnight PHT and never shown | `src/lib/event-time.ts` `dateOnlyBulletin` | Official date; the midnight time is ours and hidden |
| Ages ("5h ago") | Now minus the source's time | `src/lib/incidents.ts` `formatRelativeTime` | Ours |
| Volcano bulletin "stale" flag | Bulletin older than 2 days | `phivolcs-volcano.ts` `BULLETIN_STALE_MS` | Ours (bulletins are daily) |
| Volcano advisory on the card | PHIVOLCS volcano advisories (e.g. a lahar advisory) listed before the daily bulletin are shown in PHIVOLCS's words with their issue time for 2 days after issue; the daily bulletin (up to the 3 newest links tried) still gives the level, danger zone and hazards; if no daily bulletin can be read, the volcano source is shown as having problems | `phivolcs-volcano.ts` `parseVolcanoAdvisory`, `ADVISORY_SHOW_MS`, `MAX_LINKS_TRIED` | Official text; the 2-day window is ours |
| Typhoon bulletin "stale" flag | Bulletin older than 9 hours | `pagasa.ts` `TC_BULLETIN_STALE_MS` | Ours (PAGASA issues every 3 to 6 hours) |
| Rainfall warning "stale" flag and cut-off | Older than 4 hours: flagged ("PAGASA may have issued a newer one"); older than 24 hours: not shown | `pagasa-rain.ts` `RAIN_STALE_MS`, `RAIN_MAX_AGE_MS` | Ours (PAGASA issues the next warning within about 3 hours) |
| River basin time | The basin page's "ISSUED AT" when there is one; otherwise when DisasterPH first saw the status, labelled "First seen by DisasterPH" (the status table and PDF bulletins carry no time DisasterPH can read) | `pagasa-rain.ts` `basinIncidents` | Official when issued; first-seen time ours |
| Sources line ("Sources: 4 of 4 live · updated 2m ago") | Counts the 4 primary sources whose status is healthy; "updated" is the oldest last success among them; any other source is named with its state and last success. Offline: "can't be checked while offline (last checked …)" | `src/components/disasterph/sources-line.tsx` | Ours, from the health below |
| Source health (Healthy / Delayed / Degraded) | Last success under 5 min old = healthy, over 15 min = delayed, over 30 min = degraded; a failed fetch = degraded (3 in a row = offline, shown as degraded); content that couldn't be read reliably = degraded | `src/lib/ingest/store.ts` `recordFetch`, `getSourceHealth` | Ours |
| Which events are listed | Earthquakes M3.0+ from the last 7 days; feed and counts use the last 10 days | `phivolcs.ts` `EQ_MIN_MAGNITUDE`, `EQ_WINDOW_DAYS`; `disasterph-command.tsx` | Ours |
| New-event alerts | Only events started within 6 hours alert as "new"; escalations always alert | `src/lib/alerts.ts` `NEW_ALERT_MAX_AGE_MS` | Ours |
| Same quake from PHIVOLCS and USGS | Within 2 minutes and 100 km = same event; the USGS copy is hidden | `src/lib/ingest/scheduler.ts` `sameQuake` | Ours |

## Map drawing

| Value | How | Code | Basis |
|---|---|---|---|
| Volcano danger-zone circle | Radius from the PHIVOLCS bulletin's Permanent Danger Zone (accepted only if more than 0 and at most 30 km); no circle if the bulletin gives none (e.g. Taal). Drawn as a 64-point great-circle ring on the same sphere as the inside/outside distance. When chosen: stronger fill and outline, the label "{n} km Permanent Danger Zone (PHIVOLCS)" just inside its top (one line on wide maps; on maps under 640 px wrapped at 12 ems, about two lines), and the camera fits the whole circle in the clear part of the map (popover beside it on wide screens; on phones clear of the button row on the left and the zoom column on the right, 60 px) | `src/lib/danger-zone.ts` `pdzRadiusKm`, `zoneRing`; `src/components/disasterph/mapbox-map.tsx` `syncHazardZones`; `src/lib/map-camera.ts` `zonePadding`, `zoneLabelMaxWidth`, `PHONE_CONTROL_COLUMN` | Official radius, our circle drawing |
| Storm track line | NASA EONET positions; dashed where EONET marks them as forecast | `mapbox-map.tsx` `syncTyphoonTracks` | Official (NASA EONET) |
| Earthquake marker | Circle sized by magnitude, magnitude written on it, ring colour = our severity label | `src/lib/map-event-layers.ts` | Official magnitude; ring colour ours |
| Far-offshore earthquake framing | A chosen offshore PHIVOLCS earthquake 40 km or more from the town PHIVOLCS measures from: the map shows the quake and that town (worked back from PHIVOLCS's own "346 km S 21° E of ..."), quake at mid-height, up to zoom 9; the quake is drawn on its own (not clustered) while chosen, and a cluster's "max M" line next to it is hidden | `src/lib/quake-context.ts` `offshoreContextBounds`, `OFFSHORE_CONTEXT_MIN_KM`; `src/lib/map-event-layers.ts` `QUAKE_PICKED_SOURCE` | Ours (display); distance and bearing are PHIVOLCS's |
| Chosen-event popover (wide maps) | Beside the marker (to its right), centred on it vertically, when the map leaves at least 260 px after 360 px for the popover; the camera keeps 120 px above and below the marker; phones keep the bottom card | `src/lib/map-camera.ts` `popoverFitsBesideZone`, `POPOVER_SIDE_ROOM`; `mapbox-map.tsx` | Ours |
| Earthquake clusters | Nearby quakes grouped (MapLibre clustering, radius 38 px, none from zoom 9); label = count and largest magnitude. Tapping a cluster zooms in until it splits, centred in the clear part of the map (above the phone list panel) | `src/lib/map-event-layers.ts`; `src/lib/map-camera.ts` `clearAreaOffset` | Ours (display); magnitudes official |
| Hazard chip reframing | When the resident picks a hazard chip and none of the events shown is at least 40 px inside the clear part of the map (off screen, or half under an edge), the map fits them (at least 50 km around a lone event, no closer than zoom 8). Only a chip pick does this; a data refresh never moves the camera | `src/lib/map-camera.ts` `chipNeedsFit`, `CHIP_VIEW_MARGIN`, `createChipFramer`; `mapbox-map.tsx` `CHIP_FIT_MIN_KM`, `CHIP_FIT_MAX_ZOOM` | Ours |
| Volcano marker | Triangle with the PHIVOLCS alert level number; colour per level 1-5 | `src/lib/map-event-layers.ts` | Official level; colours ours |
| Tropical cyclone marker | Circle with the highest PAGASA wind signal number ("TC" if none) | `src/lib/map-event-layers.ts` | Official signal |
| Earthquake fading | Opacity by age: solid in the last hour, fainter after 1, 6, 24 and 48 hours | `src/lib/map-event-layers.ts` `AGE_OPACITY` | Ours (display) |
| Earthquake time and magnitude filters | Last 1h/6h/24h/48h/7d (default 24h), M3.5+ by default or M3.0+; earthquakes only, applied to the map, list and counts; measured from when the data was generated | `src/lib/quake-filters.ts` | Ours (display choice) |
| Status strip ("Mayon at Alert Level 3 · 1 earthquake M4.0+ in the last 24 h · No active tropical cyclone") | Volcano levels as PHIVOLCS gives them (named from Level 2, Level 1 counted); count of M4.0+ quakes that started in the last 24 h; PAGASA cyclones with their highest signal; a part is replaced by "unavailable" when its source was never read. No combined score | `src/lib/status-strip.ts` | Official values; the count and wording are ours |
| Base-map labels hidden near markers | A place name that would overlap a marker is not drawn | `src/lib/map-event-layers.ts` (blocker layers) | Ours (display) |
| ~~Earthquake "felt area" circle~~ | Removed in map Phase 1: 25 to 200 km guessed from magnitude | — | Was ours, looked official |
| ~~Typhoon wind circle~~ | Removed in map Phase 1: wind speed × 0.8 km | — | Was ours, looked official |
| List order | Newest first by default (event time), or highest level first (our severity label, then newest). The list only: the map does not depend on it | `src/lib/list-sort.ts` | Ours (display choice) |
| Chosen event | Counts only while the event is in the current view (area, tab, earthquake filters); otherwise no card and no `event` in the URL | `src/components/disasterph/disasterph-command.tsx` | Ours (display) |
| Shareable view URL | Allowed parameters only (view, show, layers, range, mag, event), each checked against a fixed list; defaults left out; never saved places, coordinates or a location-derived region | `src/lib/view-url.ts` | Ours |
| Link preview text (Messenger, Viber…) | Region links: the area summary counts above plus "Official data from PHIVOLCS and PAGASA, checked {time}", with the not-an-all-clear caveat when there are none; event links: the event title, its publisher and its time as on the card; otherwise the status strip | `src/lib/share-preview.ts` | Official values; counts and wording ours |
| Tsunami bulletin on an earthquake | PHIVOLCS's latest readable Tsunami Information for a listed earthquake within 10 minutes and 150 km of it (PHIVOLCS revises times and locations) | `phivolcs-tsunami.ts` `tsunamiForQuake` | Ours (matching); the bulletin is official |
| Tsunami warning shown for | 24 hours after the bulletin was issued; bulletins of earthquakes from the last 7 days are read (each once) | `phivolcs-tsunami.ts` `TSUNAMI_SHOW_MS`, `TSUNAMI_RECENT_MS` | Ours |
| Newer tsunami bulletin as a PDF | When the latest bulletin is a PDF only, the earlier HTML bulletin is shown as earlier ("may be out of date") with the PDF linked; DisasterPH does not read PDFs | `phivolcs-tsunami.ts` `fetchPhivolcsTsunami`, `tsunami-info.tsx` | Official links; the note is ours |
| Closed-tab tsunami push | Each PHIVOLCS Tsunami Warning or Advisory naming Philippine areas, pushed once per bulletin (a newer PDF-only bulletin is a new push), to every browser with closed-tab alerts on, for the whole country (saved places never leave the device); not pushed if issued more than 3 hours ago; "Critical only" alert setting gets warnings only | `src/lib/tsunami-push.ts` `tsunamiPushAlerts`, `TSUNAMI_PUSH_MAX_AGE_MS`; `src/app/api/cron/tsunami/route.ts` | Ours; the text is PHIVOLCS's heading and recommended action |
| Telegram tsunami posts | The same bulletins as the closed-tab push (warnings and advisories, issued in the last 3 hours, once per bulletin and per newer PDF), posted once to the Telegram channel; retried next minute after network or Telegram server errors only | `src/lib/telegram.ts`, `src/app/api/cron/tsunami/route.ts` | Ours; the text is PHIVOLCS's heading and recommended action |
| Tsunami check frequency | Every minute (other sources every 3 minutes), by the every-minute cron jobs; pages poll every minute | `src/lib/ingest/scheduler.ts` `TSUNAMI_TTL_MS` | Ours |
| Saved snapshot (fast first load) | Pages and `/api/incidents` answer from the last refresh saved in Supabase; an every-minute job fetches each source when its last fetch (in the snapshot) is due: tsunami information every minute, the rest every 3 minutes, allowing 30 s for fetch time; a read refreshes in the background (once per instance) only when the data is older than 3 minutes; no data at all: a live scrape, waited for; saved only if newer than the saved one; never saved by a run that could not read it first. Freshness ("None active" vs "Unavailable") is judged against the time now from the saved source health; `generated_at` is when the data was produced. The browser's first poll waits the normal minute (at once if the page's data is over 5 minutes old: restored by Back or from the offline cache) | `src/lib/ingest/scheduler.ts` `refreshDueSources`, `ensureFreshData`; `src/lib/ingest/snapshot.ts`; `src/app/api/cron/refresh/route.ts`; `src/lib/poll-timing.ts`; [data-snapshot.md](data-snapshot.md) | Ours |
| Tsunami marker and "your area" | Marker at the middle of the coastal provinces PHIVOLCS names (card: not an exact location); "your area" and saved places by their regions; never hidden by area, tab or layer filters | `phivolcs-tsunami.ts`, `disasterph-command.tsx` | Ours (display); the provinces are PHIVOLCS's |
| Rainfall warning title and heading | The provinces in PAGASA's own words with the towns it lists in brackets left out ("Quezon, Rizal and Laguna"); titles name at most three, then "and N more" (on the page in the visitor's language, e.g. "at N pa", from `title_kind` and `title_provinces`; shared links and pushes keep the English title; PAGASA's product names and levels stay as published). The card keeps PAGASA's full list (with towns) under "Areas named by PAGASA". Hashtag names ("#CamarinesNorte") are written with spaces ("Camarines Norte") | `pagasa-rain.ts` `provincesOnly`, `shortAreaList`, `areaNames`, `dehash`; `src/lib/incident-title.ts` | Ours (shortening); names official |
| Province shapes (for shading warning areas) | One shape per province from PSGC boundaries (faeldon/philippines-json-maps, PSGC as of 31 Dec 2023), simplified (Douglas-Peucker 0.005°, about 0.5 km; 4 decimals); "Metro Manila" is the four NCR districts merged; a name matches shapes as follows: a province or its island/old name -> that province, "Maguindanao" -> del Norte and del Sur, a city named on its own -> none. Fetched only when something is shaded (Phase 2 onwards) | `scripts/build-ph-provinces.mjs` -> `public/map/ph-provinces.geojson`; `src/lib/geo/ph-provinces.ts` `ProvinceMatch.psgcs`; `src/lib/map-province-areas.ts` | Official boundaries (simplified by us); the name matching is ours |
| Rainfall warning areas (map shading) | The provinces each PAGASA Heavy Rainfall Warning level names (from its own text, towns in brackets ignored), filled in the level's colour (Red, Orange, Yellow; fill about 28%, outline 1.5 px); a province named under two levels takes the higher one; Rainfall Advisories and river basins are not shaded; a warning whose text names no province gets no area (its marker still shows). When PAGASA's rainfall pages were not all read in the last 15 minutes, the last known areas are drawn faint (about 12%) with a dashed outline, and the tooltip and card say "Last known, as of {time}". Tap or click an area: the warning's card; markers take priority. Province shapes are downloaded only when something is shaded; switch in Layers → Rain & flood (on by default, remembered in this browser) | `src/lib/map-area-layers.ts` `rainAreas`, `areaCollection`; `pagasa-rain.ts` `province_psgcs`; `mapbox-map.tsx` | Official areas; colours, opacity and "last known" rule ours |
| Rainfall warning marker | One per warning level, at the average position of the listed provinces (each province's centre = the average of its town positions); the card says it is not an exact location and has no "Open in Maps" | `pagasa-rain.ts` `placeOf`, `provinceCentroid` | Ours (display); the provinces are PAGASA's |
| River basin provinces | Which provinces each of the 18 basins and 4 dam sub-basins covers, used for the marker and for "your area". **From general geography, not from PAGASA; verify** | `pagasa-rain.ts` `BASIN_PROVINCES` | Ours (unverified lookup); the card says so |
| Rainfall/flood "your area" and saved places | The regions of the provinces PAGASA lists ("warning_regions"), like a typhoon's wind-signal regions | `src/lib/event-regions.ts` `namedRegions` | Ours (province to region), provinces official |
| Base map | OpenFreeMap: Positron (light theme, plain grey since map Phase 6) or Dark; free, no key | `src/lib/mapbox.ts` | Third-party map (OpenStreetMap data) |
| Outline map (fallback base) | Shown when the base map cannot load: its style fails, its tile source fails, or base tiles keep failing (3 while offline; 6 online with none loaded). A plain outline of the 18 regions (PSGC regions via faeldon/philippines-json-maps, MIT, ~1 km simplification, rounded to ~100 m), kept by the service worker. Switches back by itself when the device comes back online, or on "Try again" | `src/lib/map-fallback.ts`, `scripts/build-ph-outline.mjs`, `public/map/ph-outline.json` | Official boundaries (simplified); thresholds ours |
| Offline banner | "Offline: showing last saved data from {time}." The time is when the shown data was generated by the server, not when it was saved on the device | `src/components/disasterph/disasterph-command.tsx` | Ours (wording from the map handoff addendum) |

## Tabs and labels

| Value | How | Code | Basis |
|---|---|---|---|
| Flood and Landslide tabs | Hidden unless a source reports one (these hazards aren't monitored; only NASA EONET reports them, rarely) | `disasterph-command.tsx`, `src/app/pulse/page.tsx` | Ours |
| Typhoon tab "None active" | Shown when no tropical cyclone is listed anywhere AND PAGASA was read in the last 15 minutes AND its bulletin page says no bulletin is active; otherwise "Unavailable" | `disasterph-command.tsx`; `src/lib/source-freshness.ts` `noCycloneConfirmed`, `SOURCE_FRESH_MS` | Ours, from PAGASA data |
| When a source counts as current | Read successfully in the last 15 minutes. Only then may the tabs, empty-tab text and status line say "none" ("No active tropical cyclone", an earthquake count, "None active"); otherwise they say the source is unavailable | `src/lib/source-freshness.ts` `readRecently` | Ours |
| Rain & flood tab "None active" and empty text | No PAGASA rainfall warning, rainfall advisory or basin status other than "Non-Flood Watch"; the empty text says "not an official all-clear", and only claims "none" (tab: "None active", else "Unavailable") when every PAGASA rainfall page was read in the last 15 minutes | `disasterph-command.tsx`, `hazard-empty-state.tsx` | Ours, from PAGASA data |
| Status line tsunami part | Each PHIVOLCS tsunami warning or advisory in effect, first: its heading and areas as published | `src/lib/status-strip.ts` | Official values; wording ours |
| Status line rain parts | Highest Heavy Rainfall Warning level with PAGASA's provinces, towns left out ("and N more"), basins grouped by PAGASA's status, and "PAGASA Weather Advisory No. N"; nothing when none in effect | `src/lib/status-strip.ts` | Official values; wording ours |
| Rainfall hazard, advice and basin forecasts | Copied from the warning or basin page ("ASSOCIATED HAZARD", the "advised to" sentence, water-level and rainfall statements) | `pagasa-rain.ts` | Official |
| Layers panel counts and rain-area line | Counts: events per layer in the chosen area and time range, every hazard (a hazard chip does not change them; when one is on, a line says it limits the map). Under the rain-area switch: "No rainfall warning areas right now (PAGASA, checked {time})" only when no PAGASA Heavy Rainfall Warning is in the data AND PAGASA's rainfall pages were read in the last 15 minutes; otherwise "PAGASA rainfall warnings unavailable" | `disasterph-command.tsx`; `src/lib/map-area-layers.ts` `rainAreaStatus` | Ours, from PAGASA data |
| Base-map labels | English name, else Latin-script, else local name; place labels outside a box around the Philippines hidden | `src/lib/map-labels.ts` | Ours (display), names from OpenStreetMap via OpenFreeMap |

## Text shown as guidance

| Value | How | Code | Basis |
|---|---|---|---|
| "What this means" line | One sentence per hazard type and severity. Earthquakes: the felt-shaking advice ("Check your home, stay away from glass") only when the epicentre is on land or under 50 km from it, PHIVOLCS expects damage, or the bulletin reports or measures Intensity V or more; otherwise "The epicentre is at sea, not near the coast", PHIVOLCS's "does not expect damage" when stated, and "Follow PHIVOLCS updates, including any tsunami information". Distance to land: nearest point of the region shapes, used for the rule only (not shown; the title has PHIVOLCS's distance from a town) | `src/lib/plain-alert.ts`; `src/lib/quake-advice.ts` `quakeSetting`, `NEAR_COAST_KM`, `FELT_ADVICE_INTENSITY` | **Ours, paraphrased.** To be replaced in map Phase 3a by official PHIVOLCS/PAGASA wording with a source link next to each entry |
| "What to do now" tips | Tips per hazard type, filtered by severity | `src/lib/prep-guidance.ts` | **Ours, no source cited.** To be checked against NDRRMC/PHIVOLCS/PAGASA material in Phase 3a |
| Intensity names ("Strong") | **Not shown since map Phase 3a.** They were written from memory, not copied from PHIVOLCS, so they were wrongly listed here as official. Pages and cards now show only what the bulletin says ("Intensity V" and the places). Restore only after checking the PHIVOLCS Earthquake Intensity Scale page (its site blocks automated access; needs a copy saved from a browser) | `src/lib/i18n.ts` `quake.scale` (unused) | Unverified |
| Event card (phone sheet, desktop popover) | Shows only agency text where it says "PHIVOLCS"/"PAGASA": volcano status name, hazards and "should not be allowed" from the bulletin; earthquake reported intensity, damage and aftershock expectations from the bulletin; PAGASA's what-to-do. Rows without data are left out | `src/components/disasterph/event-card.tsx` | Official text, quoted |
| Tsunami pointer ("DisasterPH doesn't show tsunami warnings …") | Shown when magnitude and depth fall in a PHIVOLCS local-tsunami advisory/warning band: 6.5–7.0 and depth ≤ 50 km; 7.0–7.5 and ≤ 60; 7.5–8.0 and ≤ 70; 8.0+ and ≤ 100 | `src/lib/tsunami-check.ts` | Official bands (PHIVOLCS criteria table, Tsunami Ready Philippines workshop, 11 Dec 2025). It is a pointer to PHIVOLCS, never a tsunami status |
| Volcano "should not be allowed", hazards, monitoring | Copied from the bulletin | `phivolcs-volcano.ts` | Official |
| Typhoon precautions | Copied from the bulletin | `pagasa.ts` | Official |
| Damage / aftershocks expected | Copied from the earthquake bulletin; on the card as one sentence ("PHIVOLCS does not expect damage or aftershocks."); a value the bulletin does not state is left out | `phivolcs-eq-bulletin.ts`; `src/lib/quake-advice.ts` `quakeExpectation` | Official |
| Earthquake magnitude label | "M5.0" on the list, map and card; the magnitude type as PHIVOLCS writes it ("Ms 5.0") only in Full details | `event-card.tsx`, `quake-bulletin.tsx` | Official value |
| Saved-place caveat, disclaimer | Fixed text | `src/lib/i18n.ts` | Ours (product wording) |

## Not computed anywhere (checked)

- **Tsunami status.** No source DisasterPH reads states one. The USGS `tsunami` flag is stored but never shown (it is not a warning).
- **"Safe", "not affected", "all clear".** No string says this. Saved-place text says "near" and carries the caveat that it cannot tell whether people are okay.
