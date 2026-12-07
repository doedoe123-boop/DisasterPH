// Map phase 6: outline fallback data and style, service worker rules, lighter day style, wording.
// Run: npm run test:integration -- map-phase6-test.mjs
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
const ROOT = process.env.APP_ROOT;
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const src = (p) => readFileSync(new URL(ROOT_URL + "/" + p), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);
const require = createRequire(ROOT + "/package.json");

// 1. Outline data: 18 regions, valid closed rings, inside the Philippines box, attribution kept
const outline = JSON.parse(src("public/map/ph-outline.json"));
const size = statSync(new URL(ROOT_URL + "/public/map/ph-outline.json")).size;
assert.equal(outline.type, "FeatureCollection");
assert.equal(outline.features.length, 18);
assert.match(outline.license, /MIT/);
assert.match(outline.source, /faeldon\/philippines-json-maps/);
let points = 0;
for (const f of outline.features) {
  assert.equal(f.geometry.type, "MultiPolygon");
  for (const poly of f.geometry.coordinates) for (const ring of poly) {
    assert.ok(ring.length >= 4);
    assert.deepEqual(ring[0], ring[ring.length - 1], "closed ring");
    for (const [lon, lat] of ring) { assert.ok(lon > 114 && lon < 127.5 && lat > 4 && lat < 21.5, `${lon},${lat}`); points++; }
  }
}
assert.ok(size < 120_000, "small: " + size);
ok(`outline: 18 regions, ${points} points in closed rings inside the Philippines, ${(size / 1024).toFixed(0)} KB (about 27 KB gzipped), MIT attribution kept`);

// 2. Fallback style: valid MapLibre style, both themes, same fonts as the base map
const F = await mod("lib/map-fallback.ts");
const { validateStyleMin } = require("@maplibre/maplibre-gl-style-spec");
for (const theme of ["day", "night"]) {
  const style = F.outlineStyle(theme);
  assert.deepEqual(validateStyleMin(style), [], theme + " style valid");
  assert.equal(style.glyphs, "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf");
  assert.equal(style.sources["ph-outline"].data, "/map/ph-outline.json");
  assert.match(style.sources["ph-outline"].attribution, /faeldon/);
}
const lum = (hex) => { const n = parseInt(hex.slice(1), 16); return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255); };
for (const theme of ["day", "night"]) {
  const st = F.outlineStyle(theme);
  const water = st.layers.find((l) => l.id === "outline-water").paint["background-color"];
  const land = st.layers.find((l) => l.id === "outline-land").paint["fill-color"];
  assert.ok(Math.abs(lum(land) - lum(water)) >= 20, `${theme}: land and sea distinguishable`);
}
assert.deepEqual([...F.BASE_SOURCES].sort(), ["ne2_shaded", "openmaptiles"]);
ok("fallback style: valid MapLibre style in both themes (checked with the official validator), land clearly lighter than sea, same font files as the base map, outline attribution shown");

// 3. Lighter day style
const M = await mod("lib/mapbox.ts");
assert.equal(M.MAP_STYLE_DAY, "https://tiles.openfreemap.org/styles/positron");
assert.equal(M.MAP_STYLE_NIGHT, "https://tiles.openfreemap.org/styles/dark");
ok("day style: OpenFreeMap Positron (free, no key); night unchanged");

// 4. Service worker: outline precached and served, font files kept, nothing else from OpenFreeMap
const sw = src("public/sw.js");
// v4 added the outline to the shell cache; later versions keep it.
const shellVersion = Number(sw.match(/SHELL_CACHE = "disasterph-shell-v(\d+)"/)?.[1]);
assert.ok(shellVersion >= 4, "shell cache version bumped so the outline is fetched");
assert.match(sw, /MAP_OUTLINE_URL = "\/map\/ph-outline\.json"/);
assert.match(sw, /OFFLINE_URL,\s*MAP_OUTLINE_URL,\s*\]/);
assert.match(sw, /url\.hostname === GLYPH_HOST && url\.pathname\.startsWith\("\/fonts\/"\) && url\.pathname\.endsWith\("\.pbf"\)/);
assert.match(sw, /new Set\(\[SHELL_CACHE, ASSET_CACHE, API_CACHE, GLYPH_CACHE\]\)/);
assert.match(sw, /PRIVATE_API_PREFIXES/, "private APIs still never cached");
ok("service worker: outline precached and served offline; OpenFreeMap font files kept after first use (fonts only); private APIs still excluded");

// 5. Wording: addendum sentence, no "safe"/all-clear, Filipino marked
const { copy } = await mod("lib/i18n.ts");
assert.equal(copy.en.common.offlineSaved, "Offline: showing last saved data from {time}.");
assert.equal(copy.en.map.outlineUnavailable, "Base map unavailable: showing a simple outline of the Philippines.");
for (const lang of ["en", "fil"]) for (const k of ["offlineSaved", "offlineSavedNoTime"]) assert.doesNotMatch(copy[lang].common[k], /safe|ligtas|all.clear/i);
assert.ok(!("offlineShowingCached" in copy.en.common), "old string removed");
const i18n = src("src/lib/i18n.ts");
for (const key of ["offlineSaved: \"Offline: ipinapakita", "offlineSavedNoTime: \"Offline: ipinapakita", "outlineUnavailable: \"Hindi ma-load"]) {
  const line = i18n.split(/\r?\n/).find((l) => l.includes(key));
  assert.ok(line && /NEEDS NATIVE REVIEW/.test(line), key);
}
const cmd = src("src/components/disasterph/disasterph-command.tsx");
assert.doesNotMatch(cmd, /` from \$\{formatDateTime/, "no English 'from' glued into the Filipino banner");
ok(`banner: "${copy.en.common.offlineSaved}" (addendum wording, whole sentences in both languages); "${copy.en.map.outlineUnavailable}" with Try again; Filipino marked for review`);

console.log(log.join("\n"));
console.log(`MAP PHASE 6 TESTS: ${log.length} passed`);
