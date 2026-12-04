import type { ExpressionSpecification, GeoJSONSource, Map as MlMap } from "maplibre-gl";
import type { Incident, SourceStatus } from "@/types/incident";
import { RAIN_COLORS, firstLabelLayer } from "@/lib/map-event-layers";
import type { ProvinceAreas } from "@/lib/map-province-areas";
import { noRainConfirmed, readRecently } from "@/lib/source-freshness";

/*
 * Warning areas on the map: the provinces a PAGASA Heavy Rainfall Warning
 * names, shaded by level (Red, Orange, Yellow). Official areas only: the
 * provinces come from PAGASA's own text (pagasa-rain.ts `province_psgcs`).
 *
 * - One shape per province, with its highest level when two warnings name it.
 * - When PAGASA's rainfall pages were not read in the last 15 minutes, the
 *   last known areas are drawn faint with a dashed outline ("stale").
 * - Drawn below the event markers and the base map's labels.
 */

export const AREA_SOURCE = "hazard-areas";
export const AREA_FILL_LAYER = "hazard-areas-fill";
const AREA_LINE_LAYER = "hazard-areas-line";
const AREA_STALE_LINE_LAYER = "hazard-areas-line-stale";
const AREA_SELECTED_LAYER = "hazard-areas-selected";

export type RainLevel = "Red" | "Orange" | "Yellow";
const LEVEL_RANK: Record<RainLevel, number> = { Red: 3, Orange: 2, Yellow: 1 };
export const RAIN_AREA_COLORS: Record<RainLevel, string> = {
  Red: RAIN_COLORS["ev-rain-red"],
  Orange: RAIN_COLORS["ev-rain-orange"],
  Yellow: RAIN_COLORS["ev-rain-yellow"],
};

export interface RainArea {
  psgc: number;
  level: RainLevel;
  /** The warning whose card opens when the area is chosen. */
  incidentId: string;
  /** PAGASA's rainfall pages not read in the last 15 minutes: the last known area. */
  stale: boolean;
}

function isLevel(value: unknown): value is RainLevel {
  return value === "Red" || value === "Orange" || value === "Yellow";
}

/**
 * The provinces to shade for the rainfall warnings among `incidents`: one
 * entry per province with its highest level. A warning whose text matched no
 * province has no area (its marker still shows).
 */
export function rainAreas(incidents: Incident[], sources: SourceStatus[], now: number = Date.now()): RainArea[] {
  const stale = !readRecently(sources, "PAGASA_RAIN", now);
  const byPsgc = new Map<number, RainArea>();
  for (const i of incidents) {
    const m = i.metadata;
    if (i.source !== "PAGASA" || m.product !== "rainfall_warning" || !isLevel(m.warning_level)) continue;
    const codes = typeof m.province_psgcs === "string" ? m.province_psgcs.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
    for (const psgc of codes) {
      const prev = byPsgc.get(psgc);
      if (!prev || LEVEL_RANK[m.warning_level] > LEVEL_RANK[prev.level]) {
        byPsgc.set(psgc, { psgc, level: m.warning_level, incidentId: i.id, stale });
      }
    }
  }
  return [...byPsgc.values()];
}

/** GeoJSON for the area layers: the province shapes with each area's level and colour. */
export function areaCollection(areas: RainArea[], shapes: ProvinceAreas | null): GeoJSON.FeatureCollection {
  if (!shapes || areas.length === 0) return { type: "FeatureCollection", features: [] };
  const byPsgc = new Map(shapes.features.map((f) => [f.properties.psgc, f]));
  const features: GeoJSON.Feature[] = [];
  for (const a of areas) {
    const shape = byPsgc.get(a.psgc);
    if (!shape) continue;
    features.push({
      type: "Feature",
      id: a.psgc,
      geometry: shape.geometry,
      // Plain values only (map feature properties).
      properties: {
        psgc: a.psgc,
        name: shape.properties.name,
        level: a.level,
        color: RAIN_AREA_COLORS[a.level],
        incidentId: a.incidentId,
        stale: a.stale,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

/** Below volcano danger zones, base map labels and event markers. */
function beforeId(map: MlMap): string | undefined {
  if (map.getLayer("hazard-zones-fill")) return "hazard-zones-fill";
  const label = firstLabelLayer(map);
  if (label) return label;
  // The outline fallback has no labels: stay under the markers.
  return map.getStyle()?.layers?.find((l) => l.id.startsWith("events-"))?.id;
}

/** Add (or refresh) the area source and layers; idempotent, also after a style swap. */
export function syncAreaLayers(map: MlMap, data: GeoJSON.FeatureCollection, selectedIncidentId: string | null): void {
  const existing = map.getSource(AREA_SOURCE) as GeoJSONSource | undefined;
  if (existing) {
    existing.setData(data);
  } else {
    map.addSource(AREA_SOURCE, { type: "geojson", data, promoteId: "psgc" });
    const before = beforeId(map);
    const stale: ExpressionSpecification = ["boolean", ["get", "stale"], false];
    map.addLayer({
      id: AREA_FILL_LAYER,
      type: "fill",
      source: AREA_SOURCE,
      paint: { "fill-color": ["get", "color"], "fill-opacity": ["case", stale, 0.12, 0.28] },
    }, before);
    map.addLayer({
      id: AREA_LINE_LAYER,
      type: "line",
      source: AREA_SOURCE,
      filter: ["!", stale],
      paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-opacity": 0.9 },
    }, before);
    map.addLayer({
      id: AREA_STALE_LINE_LAYER,
      type: "line",
      source: AREA_SOURCE,
      filter: stale,
      paint: { "line-color": ["get", "color"], "line-width": 1.5, "line-opacity": 0.7, "line-dasharray": [2, 2] },
    }, before);
    map.addLayer({
      id: AREA_SELECTED_LAYER,
      type: "line",
      source: AREA_SOURCE,
      filter: ["==", ["get", "incidentId"], ""],
      paint: { "line-color": ["get", "color"], "line-width": 3 },
    }, before);
  }
  map.setFilter(AREA_SELECTED_LAYER, ["==", ["get", "incidentId"], selectedIncidentId ?? ""]);
}

/** The shaded area under a screen point (lowest priority: markers win), or null. */
export function areaAt(map: MlMap, point: { x: number; y: number }): { incidentId: string; name: string; level: RainLevel; stale: boolean } | null {
  if (!map.getLayer(AREA_FILL_LAYER)) return null;
  const f = map.queryRenderedFeatures([point.x, point.y], { layers: [AREA_FILL_LAYER] })[0];
  const p = f?.properties;
  if (!p || typeof p.incidentId !== "string" || !isLevel(p.level)) return null;
  return { incidentId: p.incidentId, name: String(p.name ?? ""), level: p.level, stale: p.stale === true || p.stale === "true" };
}

/**
 * What the Layers panel says under the rain-area switch (QA #7):
 * - "areas": warning areas to shade (no extra line);
 * - "none": PAGASA was read recently and names none (with the last good read);
 * - "unavailable": PAGASA was not read recently, so "none" cannot be said.
 * Uses every incident, not just the ones a filter leaves on the map.
 */
export type RainAreaStatus = { kind: "areas"; count: number } | { kind: "none"; checkedAt: string } | { kind: "unavailable" };

export function rainAreaStatus(incidents: Incident[], sources: SourceStatus[], now: number = Date.now()): RainAreaStatus {
  const areas = rainAreas(incidents, sources, now);
  // A warning whose text matched no province still means "not none".
  const anyWarning = incidents.some((i) => i.source === "PAGASA" && i.metadata.product === "rainfall_warning");
  if (areas.length > 0 || anyWarning) return { kind: "areas", count: areas.length };
  const checkedAt = sources.find((s) => s.source === "PAGASA_RAIN")?.last_success_at;
  if (noRainConfirmed(sources, now) && checkedAt) return { kind: "none", checkedAt };
  return { kind: "unavailable" };
}
