// Far-offshore earthquake framing: PHIVOLCS place text -> reference town -> bounds.
// Run: npm run test:integration -- quake-context-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const Q = await import(new URL(ROOT_URL + "/src/lib/quake-context.ts").href);
const log = [];
const ok = (m) => log.push("PASS " + m);
const fx = JSON.parse(readFileSync(new URL("./fixtures/offshore-quakes.json", import.meta.url), "utf8"));
const byKm = (km) => fx.find((i) => i.metadata.source_place.startsWith(km));

assert.deepEqual(Q.parsePhivolcsOffset("346 km S 21° E of Balut Island (Municipality Of Sarangani) (Davao Occidental)"), { km: 346, bearing: 159 });
assert.deepEqual(Q.parsePhivolcsOffset("013 km S 47° E of Valderrama (Antique)"), { km: 13, bearing: 133 });
assert.deepEqual(Q.parsePhivolcsOffset("045 km N 45° W of Sinait (Ilocos Sur)"), { km: 45, bearing: 315 });
assert.deepEqual(Q.parsePhivolcsOffset("020 km N 30° E of Iba (Zambales)"), { km: 20, bearing: 30 });
assert.deepEqual(Q.parsePhivolcsOffset("020 km S 30° W of Iba (Zambales)"), { km: 20, bearing: 210 });
assert.deepEqual(Q.parsePhivolcsOffset("012 km N of Iba (Zambales)"), { km: 12, bearing: 0 });
assert.equal(Q.parsePhivolcsOffset("Balut Island, Davao Occidental"), null);
assert.equal(Q.parsePhivolcsOffset("80 km E of Hernani, Philippines"), null); // USGS style: no N/S
ok("PHIVOLCS distance and bearing read from its place text (N/S, E/W, leading zeros, no angle); other text ignored");

{
  const m49 = byKm("346 km");
  const b = Q.offshoreContextBounds(m49);
  assert.ok(b);
  // The reference point should be Balut Island (about 5.40 N, 125.38 E).
  const [[minLon, minLat], [maxLon, maxLat]] = b;
  assert.ok(Math.abs(maxLat - 5.4) < 0.1 && Math.abs(minLon - 125.4) < 0.15, JSON.stringify(b));
  assert.equal(minLat, m49.latitude);
  assert.equal(maxLon, m49.longitude);
  ok("M4.9 346 km S 21° E of Balut Island: bounds reach back to Balut Island (5.4 N, 125.4 E)");
}
{
  assert.equal(Q.offshoreContextBounds(byKm("013 km")), null);
  assert.ok(Q.offshoreContextBounds(byKm("096 km")));
  const near = { ...byKm("096 km"), metadata: { ...byKm("096 km").metadata, source_place: "030 km S 33° E of Balut Island (Davao Occidental)" } };
  assert.equal(Q.offshoreContextBounds(near), null);
  const land = { ...byKm("346 km"), metadata: { ...byKm("346 km").metadata, offshore: false } };
  assert.equal(Q.offshoreContextBounds(land), null);
  const volcano = { ...byKm("346 km"), event_type: "volcano" };
  assert.equal(Q.offshoreContextBounds(volcano), null);
  ok("no special framing for quakes on land, within 40 km of the reference town, or non-earthquakes");
}
{
  const p = Q.destination(0, 120, 90, 111.195);
  assert.ok(Math.abs(p.lat) < 1e-6 && Math.abs(p.lon - 121) < 1e-3);
  ok("destination(): 111.2 km east along the equator is 1° of longitude");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
