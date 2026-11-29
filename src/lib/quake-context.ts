import type { Incident } from "@/types/incident";

/*
 * Far-offshore earthquakes: zoomed in on the epicentre the map is all sea.
 * PHIVOLCS describes each epicentre from a reference town ("346 km S 21° E
 * of Balut Island ..."), so the map can show both: the quake and the place
 * the distance is measured from.
 */

/** Closer than this, the zoomed-in map already shows the coast. */
export const OFFSHORE_CONTEXT_MIN_KM = 40;

const R_KM = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Point `km` away from (lat, lon) on compass bearing `bearingDeg`. */
export function destination(lat: number, lon: number, bearingDeg: number, km: number): { lat: number; lon: number } {
  const d = km / R_KM;
  const b = rad(bearingDeg);
  const p1 = rad(lat);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = rad(lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return { lat: deg(p2), lon: ((deg(l2) + 540) % 360) - 180 };
}

/**
 * PHIVOLCS's place text -> distance and compass bearing from the reference
 * town to the epicentre: "346 km S 21° E of ..." (also "N 45° W", "12 km N").
 */
export function parsePhivolcsOffset(place: string): { km: number; bearing: number } | null {
  const m = /^\s*0*(\d+(?:\.\d+)?)\s*km\s+([NS])(?:\s*(\d+(?:\.\d+)?)\s*°\s*([EW]))?\s+of\s/i.exec(place);
  if (!m) return null;
  const km = Number(m[1]);
  const ns = m[2].toUpperCase();
  const angle = m[3] === undefined ? 0 : Number(m[3]);
  const ew = (m[4] ?? "E").toUpperCase();
  if (!Number.isFinite(km) || !Number.isFinite(angle) || angle > 90) return null;
  const bearing = ns === "N" ? (ew === "E" ? angle : 360 - angle) : ew === "E" ? 180 - angle : 180 + angle;
  return { km, bearing: bearing % 360 };
}

/**
 * Bounds that show a far-offshore PHIVOLCS earthquake together with its
 * reference town, or null (on land, near the coast, or no usable text).
 */
export function offshoreContextBounds(incident: Incident): [[number, number], [number, number]] | null {
  if (incident.event_type !== "earthquake" || incident.metadata?.offshore !== true) return null;
  const place = incident.metadata?.source_place;
  if (typeof place !== "string") return null;
  const offset = parsePhivolcsOffset(place);
  if (!offset || offset.km < OFFSHORE_CONTEXT_MIN_KM) return null;
  const { latitude: lat, longitude: lon } = incident;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  // From the epicentre back along the bearing to the reference town.
  const ref = destination(lat, lon, (offset.bearing + 180) % 360, offset.km);
  return [
    [Math.min(lon, ref.lon), Math.min(lat, ref.lat)],
    [Math.max(lon, ref.lon), Math.max(lat, ref.lat)],
  ];
}

/**
 * The same bounds, widened so the quake sits at their vertical middle: a
 * popover beside the marker (centred on it) then has the map's full height.
 */
export function centredOnQuake(
  bounds: [[number, number], [number, number]],
  lat: number,
): [[number, number], [number, number]] {
  const [[minLon, minLat], [maxLon, maxLat]] = bounds;
  const half = Math.max(lat - minLat, maxLat - lat);
  return [
    [minLon, lat - half],
    [maxLon, lat + half],
  ];
}
