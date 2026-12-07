// PAGASA rainfall and flood warnings: parsers against real pages (live 2026-11-26 and archived active events).
// Run: npm run test:integration -- pagasa-rain-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const fx = (name) => readFileSync(new URL("./fixtures/pagasa-rain/" + name, import.meta.url), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);
const R = await mod("lib/ingest/pagasa-rain.ts");

// 1. Heavy Rainfall Warning (NCR PRSD No. 29, 25 July 2024, archived)
const w = R.parseRegionalRain(fx("regional-ncr-2024-07-24-warning.html"));
assert.equal(w.state, "active");
assert.equal(w.product.kind, "warning");
assert.equal(w.product.number, 29);
assert.equal(w.product.office, "NCR_PRSD");
assert.equal(w.product.weatherSystem, "Enhanced Southwest Monsoon (Habagat)");
assert.equal(w.product.issuedAt, "2024-07-25T00:00:00.000Z", "8:00 AM PHT");
assert.deepEqual(w.product.levels, [
  { level: "ORANGE", areas: "Zambales and Bataan", hazard: "FLOODING is still THREATENING." },
  { level: "YELLOW", areas: "Tarlac and Pampanga", hazard: "FLOODING in flood-prone areas." },
]);
assert.match(w.product.advice, /^The public and the Disaster Risk Reduction and Management Offices concerned are advised to MONITOR the weather condition and watch for the next warning to be issued at 11:00 AM today\.$/);
assert.ok(w.product.body.some((l) => /^Meanwhile, expect light to moderate/.test(l)));
assert.ok(!w.product.body.some((l) => /For more information/.test(l)), "contact line left out");
const ev = R.rainIncidents("ncrprsd", "https://www.pagasa.dost.gov.ph/regional-forecast/ncrprsd", w.product, Date.parse("2024-07-25T01:00:00Z"));
assert.deepEqual(ev.map((e) => [e.title, e.severity, e.metadata.warning_regions]), [
  ["Heavy Rainfall Warning (Orange) · Zambales and Bataan", "warning", "Central Luzon"],
  ["Heavy Rainfall Warning (Yellow) · Tarlac and Pampanga", "watch", "Central Luzon"],
]);
assert.equal(ev[0].metadata.hazard, "FLOODING is still THREATENING.");
assert.equal(ev[0].metadata.bulletin_stale, false);
assert.equal(ev[0].event_type, "flood");
assert.ok(ev[0].latitude > 14.5 && ev[0].latitude < 15.5 && ev[0].longitude > 120 && ev[0].longitude < 120.6, "between Zambales and Bataan");
assert.deepEqual(R.rainIncidents("ncrprsd", "u", w.product, Date.parse("2024-07-27T00:00:00Z")), [], "over a day old: not shown");
assert.equal(R.rainIncidents("ncrprsd", "u", w.product, Date.parse("2024-07-25T05:00:00Z"))[0].metadata.bulletin_stale, true);
ok("Heavy Rainfall Warning No. 29 (NCR PRSD, 25 Jul 2024): Orange Zambales and Bataan (Warning), Yellow Tarlac and Pampanga (Watch); PAGASA's hazard and advice verbatim; stale after 4 h, dropped after 24 h");

// 2. Rainfall Advisory (live 26 Nov 2026): town lists in parentheses do not count as provinces
const a = R.parseRegionalRain(fx("regional-ncr-2026-11-26-advisory.html"));
assert.equal(a.state, "active");
assert.equal(a.product.kind, "advisory");
assert.equal(a.product.number, 2);
assert.equal(a.product.weatherSystem, "Easterlies");
const aev = R.rainIncidents("ncrprsd", "u", a.product, Date.parse(a.product.issuedAt) + 3_600_000);
assert.equal(aev.length, 1);
assert.equal(aev[0].severity, "advisory");
assert.deepEqual(aev[0].metadata.warning_provinces.split("|"), ["Cavite", "Bulacan", "Quezon", "Rizal", "Laguna", "Batangas"]);
assert.equal(aev[0].title, "Rainfall Advisory · Cavite, Bulacan, Quezon and 3 more");
for (const p of [a.product, w.product]) assert.ok(p.body.every((l) => !/[<>]/.test(l)), "no HTML left in PAGASA's text: " + JSON.stringify(p.body));
ok(`Rainfall Advisory No. 2 (live): ${aev[0].metadata.warning_provinces.replace(/\|/g, ", ")} (Info); "Rizal" inside Laguna's town list not double-counted`);

// 3. No warning
assert.deepEqual(R.parseRegionalRain(fx("regional-sl-2026-11-26-none.html")), { state: "none", product: null });
assert.equal(R.parseRegionalRain("<html><body>changed page</body></html>").state, "unknown");
ok("'As of today, there is no Heavy Rainfall Warning Issued.' -> none; a changed page -> unknown (last known kept)");

// 4. River basins
const normal = R.parseBasins(fx("flood-2026-11-26-normal.html"));
assert.equal(normal.length, 22);
assert.ok(normal.every((b) => R.isNormalBasinStatus(b.status)));
const watch = R.parseBasins(fx("flood-2025-07-22-watch.html"));
const active = watch.filter((b) => !R.isNormalBasinStatus(b.status));
assert.deepEqual(active.map((b) => `${b.name}: ${b.status}`), [
  "Pampanga: Flood Watch", "Agno: Flood Watch", "NCR/Pasig Marikina Laguna de Bay: Flood Watch",
  "Angat Sub-basin: Flood Watch", "Ambuklao-Binga-San Roque Sub-basin: Flood Watch",
]);
assert.match(active[0].url, /^https:\/\/pubfiles\.pagasa\.dost\.gov\.ph\/.+pampanga\.pdf$/);
for (const b of watch) assert.ok(R.BASIN_PROVINCES[b.name], "province lookup for " + b.name);
const bev = R.basinIncidents(watch, new Map(), "2025-07-22T07:00:00.000Z");
assert.deepEqual(bev.map((e) => [e.title, e.severity]), [
  ["Flood Watch · Pampanga River Basin", "watch"], ["Flood Watch · Agno River Basin", "watch"],
  ["Flood Watch · NCR/Pasig Marikina Laguna de Bay River Basin", "watch"],
  ["Flood Watch · Angat Sub-basin", "watch"], ["Flood Watch · Ambuklao-Binga-San Roque Sub-basin", "watch"],
]);
assert.equal(bev[0].metadata.time_kind, "seen");
assert.equal(bev[0].metadata.basin_areas_source, "disasterph");
const again = R.basinIncidents(watch, new Map(), "2025-07-22T10:00:00.000Z", bev);
assert.equal(again[0].started_at, "2025-07-22T07:00:00.000Z", "first-seen time kept while the status is unchanged");
assert.throws(() => R.parseBasins("<html>no table</html>"));
ok("river basins: 22 rows (18 basins, 4 dam sub-basins); 22 Jul 2025 had 5 on Flood Watch -> 5 Watch events with PAGASA's PDF links; first-seen time kept; changed page throws");

// 5. Basin page
const abra = R.parseBasinPage(fx("basin-abra-2026-11-26.html"));
assert.deepEqual(abra, {
  issuedAt: "2026-11-26T01:00:00.000Z",
  observedRain: "NO SIGNIFICANT AMOUNT OF RAINFALL WAS RECORDED OVER THE BASIN DURING THE PAST 24 HOURS.",
  forecastRain: "ISOLATED RAINSHOWERS OR THUNDERSTORMS.",
  forecastWater: "WATER LEVELS WITHIN THE BASIN ARE EXPECTED TO REMAIN NORMAL DURING THE FORECAST PERIOD.",
});
ok("basin page (Abra): issue time and PAGASA's observed rainfall, forecast rainfall and water-level statements verbatim");

// 6. Weather Advisory
const adv = R.parseWeatherAdvisory(fx("advisory-2025-07-22-no29.html"));
assert.equal(adv.state, "active");
assert.deepEqual(adv.advisory, { number: 29, cause: null, issuedAt: null, url: "https://pubfiles.pagasa.dost.gov.ph/tamss/weather/weather_advisory/Advisory%2329.pdf" });
assert.deepEqual(R.parseWeatherAdvisory(fx("advisory-2026-11-26-none.html")), { state: "none", advisory: null });
ok("Weather Advisory No. 29 with its PDF (its cause and time sit in an HTML comment on PAGASA's page, so they are not read); 'no Weather Advisory issued' -> none; the commented-out rainfall table is not read");

// 7. Province centres
const c = R.provinceCentroid("Metro Manila");
assert.ok(c.lat > 14.4 && c.lat < 14.8 && c.lon > 120.9 && c.lon < 121.2);
assert.ok(R.provinceCentroid("Maguindanao"), "umbrella name -> its successor provinces");
ok("province centres from town positions (Metro Manila, Maguindanao del Norte/del Sur)");

// 8. Saved places: by the regions PAGASA names, never by distance to the (approximate) marker
const { computePlaceRisk } = await mod("lib/risk-summary.ts");
const A = await mod("lib/area.ts");
const place = (label, lat, lon) => ({ id: label, label, tag: "family", latitude: lat, longitude: lon, createdAt: "2026-11-26T00:00:00Z" });
const orange = ev[0]; // Zambales and Bataan (Central Luzon)
assert.equal(computePlaceRisk(place("Bataan", 14.6, 120.45), [orange]).monitoredIncidents.length, 1, "named region");
const cavite = place("Cavite", 14.28, 120.87); // CALABARZON, ~60 km from the marker
assert.ok(Math.hypot(cavite.latitude - orange.latitude, cavite.longitude - orange.longitude) * 111 < 110, "within the old flood radius");
assert.equal(computePlaceRisk(cavite, [orange]).monitoredIncidents.length, 0, "not named, so not matched by distance");
assert.equal(A.incidentInArea(orange, { kind: "region", region: "Central Luzon" }, []), true);
assert.equal(A.incidentInArea(orange, { kind: "region", region: "CALABARZON" }, []), false);
ok("saved places and 'your area' follow the regions of the provinces PAGASA lists; a place 60 km from the marker in an unnamed region is not matched");

// 9. Detail page "What this means": PAGASA's words, never a template of ours
const { plainAlertInterpretation } = await mod("lib/plain-alert.ts");
assert.equal(plainAlertInterpretation(orange, "en"), "PAGASA: FLOODING is still THREATENING.");
assert.equal(plainAlertInterpretation(orange, "fil"), "PAGASA: FLOODING is still THREATENING.");
assert.match(plainAlertInterpretation(aev[0], "en"), /^PAGASA: Light to moderate rains are expected over Cavite/);
assert.equal(plainAlertInterpretation(bev[0], "en"), "PAGASA: Flood Watch");
for (const e of [orange, aev[0], bev[0]]) assert.doesNotMatch(plainAlertInterpretation(e, "en"), /keep essentials|Monitor nearby water levels/);
ok("detail page 'What this means': PAGASA's associated hazard, advisory text or basin status, in both languages; no DisasterPH template");

console.log(log.join("\n"));
console.log(`PAGASA RAIN TESTS: ${log.length} passed`);
