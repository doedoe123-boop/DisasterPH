// Terrain config parsing. Run: npm run test:integration -- terrain-test.mjs
import assert from "node:assert/strict";
const { parseTerrainConfig, TERRAIN_CONFIG } = await import(new URL(ROOT_URL + "/src/lib/terrain.ts").href);
const { DEFAULT_CAMERA } = await import(new URL(ROOT_URL + "/src/lib/mapbox.ts").href);
const ok = (m) => console.log("PASS " + m);

assert.equal(TERRAIN_CONFIG, null);
ok("no environment configuration -> terrain disabled (no toggle, no DEM requests)");
for (const bad of [undefined, "", "https://dem.example/tiles.png", "http://dem.example/{z}/{x}/{y}.png", "javascript:alert(1)/{z}/{x}/{y}", "ftp://x/{z}/{x}/{y}.png"]) {
  assert.equal(parseTerrainConfig({ tiles: bad }), null, String(bad));
}
ok("rejected: missing, no {z}/{x}/{y}, plain http (non-local), javascript:, ftp");
assert.deepEqual(parseTerrainConfig({ tiles: "https://dem.example/{z}/{x}/{y}.png", attribution: " DEM © Provider " }), { tiles: "https://dem.example/{z}/{x}/{y}.png", encoding: "terrarium", attribution: "DEM © Provider" });
assert.equal(parseTerrainConfig({ tiles: "http://127.0.0.1:9400/{z}/{x}/{y}.png", encoding: "mapbox" }).encoding, "mapbox");
ok("accepted: https templates (terrarium by default, mapbox when set); http only for localhost testing");
assert.equal(DEFAULT_CAMERA.pitch, 0); assert.equal(DEFAULT_CAMERA.bearing, 0);
ok("default camera is flat and north-up (pitch 0, bearing 0)");
console.log("TERRAIN TESTS: 4 passed");
