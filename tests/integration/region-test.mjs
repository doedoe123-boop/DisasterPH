// Region lookup accuracy. Run: npm run test:integration -- region-test.mjs
import assert from "node:assert/strict";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);
const { locateRegion, regionLabel, REGION_NAMES } = await mod("lib/geo/ph-regions.ts");
const { estimateRegion, regionForMatching, regionMetadata } = await mod("lib/ingest/regions.ts");

const cities = [
  ["Manila", 14.5995, 120.9842, "National Capital Region"],
  ["Quezon City", 14.676, 121.0437, "National Capital Region"],
  ["Laoag", 18.196, 120.5927, "Ilocos Region"],
  ["Tuguegarao", 17.6132, 121.727, "Cagayan Valley"],
  ["Baguio", 16.4023, 120.596, "Cordillera Administrative Region"],
  ["San Fernando, Pampanga", 15.0286, 120.6898, "Central Luzon"],
  ["Calamba", 14.2117, 121.1653, "CALABARZON"],
  ["Puerto Princesa", 9.7392, 118.7353, "MIMAROPA"],
  ["Legazpi", 13.1391, 123.7438, "Bicol Region"],
  ["Iloilo City", 10.7202, 122.5621, "Western Visayas"],
  ["Bacolod", 10.6765, 122.9509, "Negros Island Region"],
  ["Cebu City", 10.3157, 123.8854, "Central Visayas"],
  ["Tacloban", 11.2443, 125.0039, "Eastern Visayas"],
  ["Zamboanga City", 6.9214, 122.079, "Zamboanga Peninsula"],
  ["Cagayan de Oro", 8.4542, 124.6319, "Northern Mindanao"],
  ["Davao City", 7.0731, 125.6128, "Davao Region"],
  ["General Santos", 6.1164, 125.1716, "SOCCSKSARGEN"],
  ["Cotabato City", 7.2236, 124.2464, "BARMM"],
  ["Butuan", 8.9475, 125.5406, "Caraga"],
];
const wrongOld = [];
for (const [city, lat, lon, expected] of cities) {
  const loc = locateRegion(lat, lon);
  assert.equal(loc.offshore, false, `${city} classified offshore`);
  assert.equal(loc.name, expected, city);
  assert.equal(estimateRegion(lat, lon), expected);
  if (expected !== oldEstimate(lat, lon)) wrongOld.push(city);
}
ok(`19 cities across all 18 regions resolve to the correct PSGC region (old box estimate was wrong for ${wrongOld.length}: ${wrongOld.join(", ")})`);
assert.equal(new Set(REGION_NAMES).size, 18);
ok("18 distinct regions, including Negros Island Region and MIMAROPA");

// Offshore
const near = locateRegion(12.5, 126.2); // Philippine Sea, east of Samar
assert.equal(near.offshore, true); assert.equal(near.nearName, "Eastern Visayas"); assert.ok(near.distanceKm <= 100);
assert.equal(regionLabel(near), "Offshore, near Eastern Visayas");
assert.equal(regionForMatching(12.5, 126.2), "Eastern Visayas");
ok(`offshore point east of Samar -> "Offshore, near Eastern Visayas" (${near.distanceKm} km); matches Eastern Visayas for alerts`);
const far = locateRegion(12.0, 129.5);
assert.equal(far.offshore, true); assert.equal(far.nearName, null);
assert.equal(regionLabel(far), "Offshore"); assert.equal(regionForMatching(12.0, 129.5), "Offshore");
ok("far offshore point -> 'Offshore', no region claimed");
const bay = locateRegion(14.52, 120.85); // Manila Bay water
assert.equal(bay.offshore, true); assert.ok(["National Capital Region", "CALABARZON", "Central Luzon"].includes(bay.nearName));
ok(`Manila Bay water -> offshore, near ${bay.nearName}`);

const meta = regionMetadata(12.5, 126.2);
assert.deepEqual(meta.metadata, { offshore: true, near_region: "Eastern Visayas", region_psgc: null });
const land = regionMetadata(10.3157, 123.8854);
assert.deepEqual(land, { region: "Central Visayas", metadata: { offshore: false, near_region: null, region_psgc: 700000000 } });
ok("incident metadata stores offshore flag, near_region, and the PSGC region code");
assert.equal(locateRegion(NaN, 121).offshore, true);
ok("invalid coordinates never claim a region");

// Alerts + risk matching for an offshore event
const { evaluateAlertEngine } = await mod("lib/alerts.ts");
const { computePlaceRisk } = await mod("lib/risk-summary.ts");
const now = new Date().toISOString();
const quake = { id: "PHIVOLCS:q", source: "PHIVOLCS", external_id: "q", event_type: "earthquake", title: "Offshore quake", description: "", latitude: 12.5, longitude: 126.2, severity: "critical", region: meta.region, started_at: now, updated_at: now, metadata: { magnitude: 6.8, ...meta.metadata } };
const place = { id: "p", label: "Tacloban home", tag: "home", latitude: 11.2443, longitude: 125.0039, createdAt: now };
const risk = computePlaceRisk(place, [quake]);
assert.equal(risk.monitoredIncidents.length, 1);
const events = evaluateAlertEngine([quake], [risk], {}).events;
assert.equal(events[0].incidentRegion, "Eastern Visayas");
ok("offshore quake near Samar is still matched to a Tacloban saved place, and its alert carries region 'Eastern Visayas' for region filters");

// Display in Filipino
{
  const { displayRegion } = await mod("lib/geo/ph-regions.ts");
  assert.equal(displayRegion("Offshore", "fil"), "Sa dagat");
  assert.equal(displayRegion("Offshore, near Eastern Visayas", "fil"), "Sa dagat, malapit sa Eastern Visayas");
  assert.equal(displayRegion("Offshore, near Eastern Visayas", "en"), "Offshore, near Eastern Visayas");
  assert.equal(displayRegion("Central Visayas", "fil"), "Central Visayas");
  ok("offshore labels read 'Sa dagat (malapit sa X)' in Filipino; official region names unchanged");
}

// Stored alert-region filters are migrated once to the new names
{
  const store = new Map();
  globalThis.window = globalThis;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const { getNotificationPrefs, saveNotificationPrefs } = await mod("lib/notifications.ts");
  const PREFS = "disasterph-notification-prefs";
  const base = { enabled: true, webPushEnabled: false, minSeverity: "warning", escalations: true, newPlaceImpacts: true };

  store.set("disasterph-saved-places", JSON.stringify([{ id: "a", latitude: 10.6765, longitude: 122.9509 }, { id: "b", latitude: 7.0731, longitude: 125.6128 }]));
  store.set(PREFS, JSON.stringify({ ...base, regions: ["Western Visayas", "Caraga"] })); // v1 names for Bacolod, Davao City
  assert.deepEqual(getNotificationPrefs().regions, ["Davao Region", "Negros Island Region"]);
  assert.deepEqual(JSON.parse(store.get(PREFS)).regions, ["Davao Region", "Negros Island Region"]);
  ok("stale v1 region filter (Western Visayas, Caraga for Bacolod/Davao City) migrates to Negros Island Region, Davao Region");

  // Runs once: a later manual change is not overwritten
  saveNotificationPrefs({ ...base, regions: ["CALABARZON"] });
  assert.deepEqual(getNotificationPrefs().regions, ["CALABARZON"]);
  ok("migration runs once; later saved filters are left alone");

  store.clear();
  store.set(PREFS, JSON.stringify({ ...base, regions: ["Central Luzon"] })); // no saved places
  assert.deepEqual(getNotificationPrefs().regions, []);
  store.clear();
  store.set(PREFS, JSON.stringify({ ...base, regions: [] }));
  assert.deepEqual(getNotificationPrefs().regions, []);
  ok("without saved places the filter is cleared to 'all regions' (never narrowed); empty filters stay empty");
}

function oldEstimate(lat, lon) {
  if (lat > 18) return "Cordillera Administrative Region";
  if (lat > 16 && lon < 121) return "Ilocos Region";
  if (lat > 16) return "Cagayan Valley";
  if (lat > 14.5 && lon < 121) return "Central Luzon";
  if (lat > 14 && lon < 121.5) return "National Capital Region";
  if (lat > 13 && lon < 122) return "CALABARZON";
  if (lat > 12 && lon > 123) return "Eastern Visayas";
  if (lat > 12) return "Bicol Region";
  if (lat > 10 && lon < 123) return "Western Visayas";
  if (lat > 10) return "Central Visayas";
  if (lat > 8) return "Northern Mindanao";
  if (lat > 6 && lon > 125) return "Caraga";
  if (lat > 6) return "Davao Region";
  return "BARMM";
}

console.log(log.join("\n"));
console.log(`REGION TESTS: ${log.length} passed`);
