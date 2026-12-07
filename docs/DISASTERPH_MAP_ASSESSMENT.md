# DisasterPH map assessment

**Date:** 2026-12-07 · **Commit:** `32595d0`
**Question:** keep MapLibre GL JS (improved), or move to the ArcGIS Maps SDK for JavaScript or Mapbox GL JS?

**Recommendation: keep MapLibre GL JS + OpenFreeMap.** Close the gaps with data (a gazetteer, boundaries) and small static assets, not a new renderer. Nothing on the handover's target list needs a capability that MapLibre lacks.

Labels as in the audit: [Confirmed] code, [Observed] running, [Assumption], [Investigate]. Vendor prices and terms change: every cost line below is **[Investigate: check the vendor's current pricing page]**, not a quote.

---

## 1. What the map is today

| Piece | Implementation | Evidence |
|---|---|---|
| Renderer | `maplibre-gl` ^6.19, loaded lazily with its worker URL | `package.json`, `lib/maplibre-loader.ts` |
| Basemap | OpenFreeMap vector tiles: `positron` (day), `dark` (night). Free, no key, OSM data | `lib/mapbox.ts:22,25` |
| Fallback | Simplified Philippines outline when tiles fail | `lib/map-fallback.ts`, `public/map/ph-outline.json` (94 KB) |
| Terrain | Optional DEM, switched on by `NEXT_PUBLIC_TERRAIN_DEM_*`; none configured | `lib/terrain.ts` |
| Event layers | GeoJSON sources plus symbol and circle layers; earthquakes clustered (radius 38, split from zoom 9); volcano danger-zone circles; typhoon tracks | `lib/map-event-layers.ts:344-347`, `mapbox-map.tsx` |
| Area layers | PAGASA rainfall provinces shaded by level (Red, Orange, Yellow); faint when the source is stale | `lib/map-area-layers.ts`, `public/map/ph-provinces.geojson` (188 KB, 57 KB gzip) |
| User layers | Saved-place pins, location dot (browser only) | `lib/map-user-layers.ts` |
| Camera | Moves only on a user action; clear-area padding for panels; phone rules | `lib/map-camera.ts` |
| UI | Legend; layers panel with source / updates / limits per layer; one panel at a time; 44 px controls; keyboard note | `map-legend.tsx`, `map-toolbar.tsx`, `lib/layer-info.ts`, `lib/map-panels.ts` |
| Boundaries | Regions and provinces only (faeldon/philippines-json-maps, MIT, PSGC 2023) | `src/data/ph-regions.json`, `scripts/build-ph-provinces.mjs` |
| Search | Region dropdown, "use my location"; town search only in the saved-place form | `area-bar.tsx`, `saved-places-panel.tsx` |

**Performance [Observed]:**
- the data payload is about 70 KB of JSON (62 incidents);
- the map loads after the list, so the page is usable before the map;
- checked at 360 and 390 px on phones;
- clustering keeps markers readable.

There is no React state churn while panning (handlers read refs).

---

## 2. Where the current limits actually come from

| Gap in the handover's target | Renderer? | Basemap? | Missing data? | Missing service? | UI / UX? |
|---|---|---|---|---|---|
| Barangay / municipality search | — | — | **Yes**: no barangay or municipal gazetteer | Optional (geocoder) | Yes |
| Address search | — | — | — | **Yes**: no free, unlimited geocoder with an autocomplete policy | Yes |
| Satellite basemap | — | **Yes**: no licensed free imagery chosen | — | — | Basemap switcher |
| Topographic / terrain | — | Partial: DEM hook exists, no provider | — | — | Toggle exists |
| Barangay / municipal boundaries | — | — | **Yes** | — | — |
| Official hazard polygons (flood, landslide susceptibility) | — | — | **Yes**: agencies publish text; GIS layers are on NOAH / GeoRiskPH [Investigate terms] | — | — |
| Evacuation centres | — | — | **Yes**: no verified dataset | — | — |
| Timeline / history | — | — | **Yes**: no stored history (audit W2) | — | Yes |
| Community reports layer | — | — | — | — | **Yes**: the UI was removed |
| Routing | — | — | **Yes**: no road-closure data | Yes | — |

**None of the gaps is caused by the renderer.** Each would remain after a switch to ArcGIS or Mapbox, except satellite imagery and geocoding, which those vendors sell.

---

## 3. Options compared

| | **A. MapLibre, improved** (recommended) | **B. ArcGIS Maps SDK for JS** | **C. Mapbox GL JS** |
|---|---|---|---|
| Licence | BSD-3, open source | Proprietary; the SDK is free to use, but basemaps and services need an ArcGIS account and API key | v2 and later: proprietary Mapbox ToS; needs an access token |
| Cost model | Free renderer; free OpenFreeMap tiles (donation-funded, no SLA) | Free tier, then pay per basemap tile or session and per geocode [Investigate] | Free tier of monthly map loads, then per load; geocoding priced separately [Investigate] |
| Fits project rule "no paid or key-gated services" | **Yes** | No | No |
| Bundle and low-end 3G | Already lazy-loaded; small | Large SDK (several MB of modules even when tree-shaken) [Assumption: measure]; heavier on low-end phones | Similar to MapLibre (same lineage) |
| Philippine basemap coverage | OSM: good in cities, thinner in rural barangays | Esri basemaps: commercial and OSM sources; likely better rural road and label coverage [Investigate] | Mapbox Streets is OSM-based plus its own sources; similar to OSM in rural PH [Assumption] |
| Satellite imagery | Needs a separately licensed source [Investigate: EOX Sentinel-2 cloudless, whose licence differs by year; Esri World Imagery needs an account] | Included (World Imagery) with an account | Included with a token |
| Geocoding (PH) | Not included; build a PSGC gazetteer (§4) or self-host Photon [Investigate] | Included, paid per request | Included, paid per request; PH address quality uneven [Assumption] |
| Spatial analysis in the browser | Small: turf-style helpers would be needed | **Strong**: geometry engine, feature layers, query APIs | Same as MapLibre |
| GIS service integration (ArcGIS REST, WMS) | WMS raster and GeoJSON yes; ArcGIS FeatureServer through GeoJSON queries | **Native** | Same as MapLibre |
| Migration effort from today | **None** | **High**: rewrite `mapbox-map.tsx` (1,577 lines), the layer builders, camera rules, styles and private browser tests | **Medium**: API-compatible fork; style, token, billing and licence changes; layer code mostly ports |
| Vendor dependence | Low; tiles replaceable (any MapLibre style) | High | High |
| Long-term maintenance | Active OSS project, Linux Foundation stewardship | Vendor-supported; fast-moving major versions | Vendor-supported |

**When ArcGIS would win.** If DisasterPH must consume many **ArcGIS FeatureServer** layers from government partners (some PH agencies publish through ArcGIS Online), or needs heavy in-browser analysis (buffers, overlays, statistics), and an LGU partner already holds an ArcGIS licence. Today none of these is true [Investigate partner requirements]. Even then, the FeatureServer layers can be read as GeoJSON and drawn in MapLibre.

**When Mapbox would win.** Mostly never for this project: it gives the same renderer for money and a key. Its only real advantages here are bundled satellite imagery and geocoding, both of which can be bought or replaced without moving the renderer.

---

## 4. Recommended map improvements (in order)

1. **PSGC gazetteer search (no service).**
   - Build a static index: region / province / municipality / barangay names with PSGC codes and a centroid. Barangays are about 42,000 rows, so roughly 1 to 2 MB raw and about 300 to 500 KB gzip [Assumption: measure], split per region and loaded on demand.
   - It handles ambiguous names ("San Isidro": dozens) with the province shown in each suggestion.
   - Source: PSA PSGC names and codes, plus centroids from the boundary dataset (§4.2).
   - This covers the handover's "Explore" goal for every administrative level. Address search stays out of scope.
2. **Municipal and barangay boundaries as PMTiles**, served as static files.
   - Build with tippecanoe from the same MIT dataset already used for provinces.
   - Draw only when zoomed in and when an area is selected.
   - It is one small new dependency (the `pmtiles` protocol for MapLibre) and needs no server.
3. **Layer metadata.**
   - The layers panel already shows source, update cadence and limits.
   - Add "last updated" per layer from the source health, and the data type (point / area / reference).
4. **Community layer.**
   - Draw verified reports and pending reports (pending for reviewers only).
   - Make the styling distinct from official data: shape *and* label, never colour alone.
5. **Basemap switcher.**
   - Light and dark exist.
   - Add satellite only after a licence is confirmed in writing for public, non-commercial use [Investigate].
   - Add terrain through a free DEM, e.g. AWS Terrain Tiles or Mapzen terrarium [Investigate terms].
6. **Timeline.** Only after advisory history is stored (implementation plan, step F1).

**Deferred:**
- routing (no closure data; must never imply a safe route);
- vector-tiling the event layers (data is too small to need it);
- PostGIS (below).

## 5. PostGIS: useful, but not yet

**Today:** every spatial operation is small and runs client side.
- Point in region: 17 polygons.
- Province matching: by PSGC code, not geometry.
- Distance to saved places: the places never leave the device, so the server **must not** do it anyway.

**PostGIS becomes worth it when:**
1. community reports exist in volume and need "reports in barangay X" or "reports within the PAGASA-named provinces" for reviewers;
2. stored advisories need "which barangays fall inside this official polygon" once polygons are available.

Supabase supports PostGIS as an extension in the same database, so there is no new infrastructure. Plan: enable it with the community-reports step, add `geography(Point)` plus a GiST index on reports, and load municipal and barangay polygons as a reference table.

## 6. Risks to watch

- **OpenFreeMap has no SLA.**
  - The outline fallback already keeps the map usable.
  - If uptime becomes contractual, the same styles can be self-hosted (OpenMapTiles plus a static host) or swapped for MapTiler or Stadia, which are paid and keyed. Any of these is a style URL change, not a renderer change.
- **Imagery and terrain licences.** Some "free" sources are non-commercial only or need attribution layouts. Get written confirmation before shipping.
- **Data currency.** The boundary dataset is PSGC 2023. New barangays, renames and splits happen, so record the PSGC version in the layer info.
