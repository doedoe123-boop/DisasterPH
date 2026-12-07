// Map phase 4: danger zones and the saved-place line.
// Run: npm run test:integration -- map-phase4-test.mjs
import assert from "node:assert/strict";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const Z = await mod("lib/danger-zone.ts");
const { copy } = await mod("lib/i18n.ts");

const volcano = (km, extra = {}) => ({ id: "PHIVOLCS:volcano-mvo", event_type: "volcano", source: "PHIVOLCS", title: "Mayon Volcano — Alert Level 3", latitude: 13.257, longitude: 123.685, metadata: { alert_level: 3, pdz_radius_km: km, ...extra } });
const place = (label, lat, lon) => ({ id: label.replace(/\W/g, ""), label, tag: "family", latitude: lat, longitude: lon, createdAt: "2026-11-26T00:00:00Z" });

// 1. Radius only from the bulletin
assert.equal(Z.pdzRadiusKm(volcano(6)), 6);
assert.equal(Z.pdzRadiusKm(volcano(null)), 0, "no radius (Taal) -> no circle");
assert.equal(Z.pdzRadiusKm(volcano(45)), 0, "implausible radius ignored");
assert.equal(Z.pdzRadiusKm({ ...volcano(6), event_type: "earthquake" }), 0);
ok("danger-zone radius comes only from the PHIVOLCS bulletin (none for Taal, implausible values ignored, never for earthquakes)");

// 2. Inside / near the edge / outside, nearest first; ~1 km uncertainty respected
const places = [
  place("Legazpi", 13.14, 123.74),   // ~14 km
  place("Lola", 13.22, 123.69),      // ~4 km
  place("Tito", 13.20, 123.685),     // ~6.3 km: within 1.5 km of the 6 km edge
  place("Manila", 14.6, 121.0),      // far away: not listed
];
const checks = Z.placeChecks(volcano(6), places);
assert.deepEqual(checks.map((c) => [c.place.label, c.relation, c.distanceKm]), [["Lola", "inside", 4], ["Tito", "edge", 6], ["Legazpi", "outside", 14]]);
const noRadius = Z.placeChecks(volcano(null), places);
assert.ok(noRadius.every((c) => c.relation === "near"), "no radius: distance only, no inside/outside verdict");
ok(`volcano: ${checks.map((c) => `${c.place.label} ${c.relation} (${c.distanceKm} km)`).join(", ")}; places over ${Z.VOLCANO_PLACE_KM} km not listed; without a radius only the distance`);

// 3. Earthquakes: distance from the epicentre within 100 km; cyclones: region under a signal
const quake = { id: "q", event_type: "earthquake", latitude: 10.93, longitude: 122.21, metadata: { magnitude: 5.1 } };
const q = Z.placeChecks(quake, [place("Pototan", 10.94, 122.63), place("Cebu", 10.32, 123.89)]);
assert.deepEqual(q.map((c) => [c.place.label, c.relation]), [["Pototan", "near"]]);
assert.ok(q[0].distanceKm >= 44 && q[0].distanceKm <= 47);
const tc = { id: "t", event_type: "typhoon", latitude: 20, longitude: 125, metadata: { signal_regions: "Cagayan Valley|Cordillera Administrative Region" } };
const t = Z.placeChecks(tc, [place("Aparri", 18.36, 121.64), place("Cebu", 10.32, 123.89)]);
assert.deepEqual(t.map((c) => [c.place.label, c.relation, c.region]), [["Aparri", "signal", "Cagayan Valley"]]);
assert.deepEqual(Z.placeChecks(volcano(6), []), [], "no saved places, no section");
assert.equal(Z.placeChecks(volcano(6), Array.from({ length: 9 }, (_, n) => place("P" + n, 13.25 + n / 1000, 123.68))).length, 5, "at most 5");
ok(`earthquake: Pototan about ${q[0].distanceKm} km from the epicentre (Cebu, 190 km, not listed); cyclone: Aparri in Cagayan Valley under a wind signal; at most 5 places`);

// 4. Wording: never "safe"; disclaimer present in both languages
for (const lang of ["en", "fil"]) {
  const c = copy[lang].common.card;
  for (const k of ["placeInside", "placeEdge", "placeOutside", "placeNearVolcano", "placeNearQuake", "placeSignal", "insideAdvice", "yourPlaces"]) {
    assert.doesNotMatch(c[k], /\bsafe\b|ligtas|not affected|no impact/i, `${lang}.${k}`);
  }
  assert.match(c.notSafetyConfirmation, lang === "en" ? /^This is not a safety confirmation\./ : /^Hindi ito kumpirmasyon na ligtas\./);
}
assert.match(copy.en.common.card.placeEdge, /approximate/);
ok("wording: inside / near the edge / outside / distance, never 'safe'; every section ends with 'This is not a safety confirmation.' (EN and FIL); edge wording notes locations are approximate");

// 4b. Outline: every point exactly the radius away (same sphere as the card's distance)
const { haversineKm } = await mod("lib/risk-summary.ts");
const ring = Z.zoneRing(13.257, 123.685, 6);
assert.equal(ring.length, 65);
assert.deepEqual(ring[0], ring[64], "closed ring");
const errs = ring.map(([lon, lat]) => Math.abs(haversineKm(13.257, 123.685, lat, lon) - 6));
assert.ok(Math.max(...errs) < 1e-6, "max error " + Math.max(...errs));
ok("zone outline: 64 great-circle points, each exactly 6 km from the summit by the same distance the card uses (closed ring)");

// 5. Camera: the popover goes beside the zone only when there is room
const C = await mod("lib/map-camera.ts");
assert.equal(C.popoverFitsBesideZone(1140), true, "desktop map 1140 px wide");
assert.equal(C.popoverFitsBesideZone(600), false, "too narrow: popover keeps its usual place");
const wide = C.zonePadding(1140, 680, 0, 0, 60, true);
assert.equal(wide.right, C.mapPadding(1140, 680, 0, 0, 60).right + C.POPOVER_SIDE_ROOM);
const phone = C.zonePadding(360, 390, 0, 210, 60, false);
const phoneBase = C.mapPadding(360, 390, 0, 210, 60);
assert.equal(phone.top, phoneBase.top);
assert.ok(phone.bottom < phoneBase.bottom && phone.bottom >= 210, "phone: tighter, but still clear of the sheet");
ok(`camera: popover beside the zone when the map is wide enough (keeps ${C.POPOVER_SIDE_ROOM} px for it); phones fit the zone tighter but still above the sheet`);

console.log(log.join("\n"));
console.log(`MAP PHASE 4 TESTS: ${log.length} passed`);
