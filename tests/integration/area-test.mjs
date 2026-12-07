// Place-first area logic. Run: npm run test:integration -- area-test.mjs
import assert from "node:assert/strict";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);
const { parseArea, serializeArea, resolveArea, incidentInArea, areaLabel, ALL_AREAS } = await mod("lib/area.ts");
const { regionMetadata } = await mod("lib/ingest/regions.ts");

// Parsing (stored values are untrusted)
assert.deepEqual(parseArea(null), ALL_AREAS);
assert.deepEqual(parseArea("{bad json"), ALL_AREAS);
assert.deepEqual(parseArea(JSON.stringify({ kind: "region", region: "Atlantis" })), ALL_AREAS);
assert.deepEqual(parseArea(JSON.stringify({ kind: "place", placeId: "" })), ALL_AREAS);
assert.deepEqual(parseArea(JSON.stringify({ kind: "region", region: "Central Visayas" })), { kind: "region", region: "Central Visayas" });
assert.deepEqual(parseArea(serializeArea({ kind: "place", placeId: "p1" })), { kind: "place", placeId: "p1" });
ok("stored area is validated: bad JSON, unknown regions, empty place ids fall back to all of the Philippines");

const now = new Date().toISOString();
const quake = (id, lat, lon) => { const w = regionMetadata(lat, lon); return { id, source: "PHIVOLCS", external_id: id, event_type: "earthquake", title: id, description: "", latitude: lat, longitude: lon, severity: "warning", region: w.region, started_at: now, updated_at: now, metadata: { magnitude: 5.2, ...w.metadata } }; };
const cebu = quake("cebu", 10.3157, 123.8854);
const offSamar = quake("off-samar", 12.5, 126.2);
const davao = quake("davao", 7.0731, 125.6128);

const cv = { kind: "region", region: "Central Visayas" };
const ev = { kind: "region", region: "Eastern Visayas" };
assert.equal(incidentInArea(cebu, cv, []), true);
assert.equal(incidentInArea(davao, cv, []), false);
assert.equal(incidentInArea(offSamar, ev, []), true);
assert.equal(incidentInArea(offSamar, cv, []), false);
for (const i of [cebu, offSamar, davao]) assert.equal(incidentInArea(i, ALL_AREAS, []), true);
ok("region area: land events by region, offshore events by nearest region; 'all' includes everything");

const home = { id: "p1", label: "Tacloban home", tag: "home", latitude: 11.2443, longitude: 125.0039, createdAt: now };
const placeArea = { kind: "place", placeId: "p1" };
assert.equal(incidentInArea(offSamar, placeArea, [home]), true);
assert.equal(incidentInArea(davao, placeArea, [home]), false);
ok("saved-place area uses the same matching as the risk summary (offshore quake near Samar affects Tacloban; Davao does not)");

assert.deepEqual(resolveArea(placeArea, []), ALL_AREAS);
assert.equal(incidentInArea(davao, placeArea, []), true);
assert.equal(areaLabel(placeArea, [home], "All"), "Tacloban home");
assert.equal(areaLabel(placeArea, [], "All"), "All");
ok("a deleted saved place falls back to all of the Philippines (never hides everything)");

console.log(log.join("\n"));
console.log(`AREA TESTS: ${log.length} passed`);
