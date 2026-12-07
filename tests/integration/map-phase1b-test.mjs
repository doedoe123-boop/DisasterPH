// Map phase 1b: place-first quake titles, tsunami source notes.
// Run: npm run test:integration -- map-phase1b-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const Q = await mod("lib/quake-place.ts");

// 1. Bearings
assert.equal(Q.quadrantToCompass("S", 49, "E"), "SE");
assert.equal(Q.quadrantToCompass("N", 75, "E"), "E");
assert.equal(Q.quadrantToCompass("S", 5, "W"), "S");
assert.equal(Q.quadrantToCompass("N", 30, "W"), "NW");
assert.equal(Q.quadrantToCompass("N", 0, "E"), "N");
assert.equal(Q.quadrantToCompass("N", 95, "E"), null);
assert.equal(Q.quadrantToCompass("E", 10, "N"), null);
ok("quadrant bearings -> 8 compass points (S 49° E = SE, N 75° E = E, S 05° W = S); invalid -> null");

// 2. Every PHIVOLCS form seen in the November 2026 list
const cases = [
  ["012 km S 49° E of Valderrama (Antique)", "M5.1 · Valderrama, Antique (12 km SE)"],
  ["037 km S 05° W of Balut Island (Municipality Of Sarangani) (Davao Occidental)", "M5.1 · Balut Island (Municipality Of Sarangani), Davao Occidental (37 km S)"],
  ["010 km North of Malungon (Sarangani)", "M5.1 · Malungon, Sarangani (10 km N)"],
  ["006 km S 29° W of Licuan", "M5.1 · Licuan (6 km SW)"],
  ["000 km N 00° E of Pototan (Iloilo)", "M5.1 · Pototan, Iloilo"],
];
for (const [raw, want] of cases) assert.equal(Q.quakeTitle(5.1, raw, Q.parsePhivolcsPlace(raw)), want, raw);
// Unknown shapes fall back to the raw text: never a made-up place.
for (const raw of ["Offshore Davao Oriental", "near the coast", "12 km of (Cebu)", ""]) {
  assert.equal(Q.parsePhivolcsPlace(raw), null, raw);
  assert.equal(Q.quakeTitle(4.2, raw, null), `M4.2 · ${raw.trim()}`);
}
ok("PHIVOLCS place text: quadrant and spelled-out bearings, nested parentheses, no province, zero distance; anything else -> raw text");

// 3. USGS backup
assert.equal(Q.quakeTitle(4.6, "45 km SSW of Sarangani, Philippines", Q.parseUsgsPlace("45 km SSW of Sarangani, Philippines")), "M4.6 · Sarangani (45 km SSW)");
assert.equal(Q.parseUsgsPlace("Mindanao, Philippines"), null);
ok("USGS place text: '45 km SSW of Sarangani, Philippines' -> 'M4.6 · Sarangani (45 km SSW)'; other shapes -> raw");

// 4. Titles from the ingesters
const P = await mod("lib/ingest/phivolcs.ts");
const rows = [{ id: "20261124T232954Z", time: new Date(Date.now() - 3600e3).toISOString(), latitude: 10.93, longitude: 122.21, depthKm: 19, magnitude: 5.1, place: "012 km S 49° E of Valderrama (Antique)", bulletinUrl: null, bulletinNo: null }];
const [inc] = P.phivolcsRowsToIncidents(rows);
assert.equal(inc.title, "M5.1 · Valderrama, Antique (12 km SE)");
assert.equal(inc.metadata.source_place, "012 km S 49° E of Valderrama (Antique)", "exact PHIVOLCS text kept");
assert.match(inc.description, /012 km S 49° E of Valderrama \(Antique\)/);
ok("PHIVOLCS incidents: place-first title; exact location text kept in metadata and description");

// 5. Tsunami source notes in code
const tsu = readFileSync(new URL(ROOT_URL + "/src/lib/tsunami-check.ts"), "utf8");
assert.match(tsu, /Last verified: \d{4}-\d{2}-\d{2}/);
assert.match(tsu, /https:\/\/oceanexpert\.org\/downloadFile\/61117/);
assert.match(tsu, /INFERRED/);
ok("tsunami bands: source, last-verified date and inferred signs noted in code");

console.log(log.join("\n"));
console.log(`MAP PHASE 1B TESTS: ${log.length} passed`);
