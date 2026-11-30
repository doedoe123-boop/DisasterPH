/**
 * Builds, from the same source files:
 *
 * - src/data/ph-provinces.json: every province and the region it belongs to
 *   (PSGC), used to match PAGASA and PHIVOLCS area names to regions.
 * - public/map/ph-provinces.geojson: one simplified shape per province (feature
 *   id = province PSGC), plus "Metro Manila" (the four NCR districts merged,
 *   id = the NCR region PSGC), for shading the areas a warning names. Loaded by
 *   the page only when there is something to shade.
 *
 * Source: faeldon/philippines-json-maps (MIT), the same dataset as the
 * region boundaries (PSGC as of 31 Dec 2023). Download the 18 files
 *   https://raw.githubusercontent.com/faeldon/philippines-json-maps/master/latest/geojson/regions/lowres/provdists-region-<PSGC>.0.001.json
 * into one folder, then run:
 *   node scripts/build-ph-provinces.mjs <folder>
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Douglas-Peucker tolerance in degrees (about 0.5 km). */
const TOLERANCE = 0.005;
/** The NCR region code: the "Metro Manila" shape uses it as its id. */
const NCR_PSGC = 1300000000;

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node scripts/build-ph-provinces.mjs <folder with provdists-region-*.json>");
  process.exit(1);
}

function perpDist(p, a, b) {
  const [x, y] = p, [x1, y1] = a, [x2, y2] = b;
  const dx = x2 - x1, dy = y2 - y1;
  if (dx === 0 && dy === 0) return Math.hypot(x - x1, y - y1);
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
function simplify(points, tol) {
  if (points.length < 3) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let max = 0, idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = perpDist(points[i], points[s], points[e]);
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol && idx > 0) { keep[idx] = 1; stack.push([s, idx], [idx, e]); }
  }
  return points.filter((_, i) => keep[i]);
}
const round = (n) => Math.round(n * 1e4) / 1e4;

let pointsIn = 0, pointsOut = 0;
/** Polygon or MultiPolygon -> list of polygons, simplified and rounded. */
function polygonsOf(geometry) {
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  return polys.map((rings) =>
    rings.map((ring) => {
      pointsIn += ring.length;
      let s = simplify(ring, TOLERANCE);
      if (s.length < 4) s = ring; // keep tiny islands rather than dropping them
      pointsOut += s.length;
      return s.map(([lon, lat]) => [round(lon), round(lat)]);
    }),
  );
}

const provinces = [];
const features = [];
const ncr = [];
for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
  const geo = JSON.parse(readFileSync(join(dir, file), "utf8"));
  for (const feature of geo.features) {
    const p = feature.properties;
    // NCR districts are merged into "Metro Manila" below.
    if (p.adm1_psgc === NCR_PSGC) {
      ncr.push(...polygonsOf(feature.geometry));
      continue;
    }
    // Independent cities and the BARMM Special Geographic Area are not
    // provinces; PAGASA names them differently (see aliases in
    // src/lib/geo/ph-provinces.ts).
    if (/Not a Province|Special Geographic Area/i.test(p.adm2_en)) continue;
    provinces.push({ name: p.adm2_en, psgc: p.adm2_psgc, regionPsgc: p.adm1_psgc });
    features.push({
      type: "Feature",
      id: p.adm2_psgc,
      properties: { psgc: p.adm2_psgc, name: p.adm2_en, regionPsgc: p.adm1_psgc },
      geometry: { type: "MultiPolygon", coordinates: polygonsOf(feature.geometry) },
    });
  }
}
if (ncr.length === 0) throw new Error("no NCR districts found");
features.push({
  type: "Feature",
  id: NCR_PSGC,
  properties: { psgc: NCR_PSGC, name: "Metro Manila", regionPsgc: NCR_PSGC },
  geometry: { type: "MultiPolygon", coordinates: ncr },
});

provinces.sort((a, b) => a.psgc - b.psgc);
features.sort((a, b) => a.id - b.id);
writeFileSync(
  new URL("../src/data/ph-provinces.json", import.meta.url),
  JSON.stringify({ source: "faeldon/philippines-json-maps (MIT), PSGC", provinces }, null, 1) + "\n",
);
const geojson = JSON.stringify({
  type: "FeatureCollection",
  source: "https://github.com/faeldon/philippines-json-maps (latest/geojson/regions/lowres/provdists-region-*.0.001.json)",
  license: "MIT License, Copyright (c) James Faeldon",
  psgcAsOf: "2023-12-31",
  simplification: `Douglas-Peucker ${TOLERANCE} degrees, coordinates rounded to 4 decimals`,
  features,
});
writeFileSync(new URL("../public/map/ph-provinces.geojson", import.meta.url), geojson);
console.log(`${provinces.length} provinces written; ${features.length} shapes, points ${pointsIn} -> ${pointsOut}, ${Math.round(geojson.length / 1024)} KB`);
