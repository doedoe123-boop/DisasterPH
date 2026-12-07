// Saved places: rounding, validation, backup, wording, typhoon signal matching, town list.
// Run: npm run test:integration -- saved-places-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);

const SP = await mod("lib/saved-places.ts");
const { computePlaceRisk } = await mod("lib/risk-summary.ts");
const { incidentInArea } = await mod("lib/area.ts");
const { evaluateAlertEngine } = await mod("lib/alerts.ts");
const { copy } = await mod("lib/i18n.ts");
const { locateRegion } = await mod("lib/geo/ph-regions.ts");

// 1. Rounding and validation
const [p] = SP.sanitizePlaces([{ id: "a", label: "  Lola's\u0007 house ", tag: "family", latitude: 11.244567, longitude: 125.003891, createdAt: "2026-01-01T00:00:00Z" }]);
assert.deepEqual(p, { id: "a", label: "Lola's house", tag: "family", latitude: 11.24, longitude: 125, createdAt: "2026-01-01T00:00:00Z" });
assert.deepEqual(SP.sanitizePlaces([
  { label: "", latitude: 14, longitude: 121 },
  { label: "Tokyo", latitude: 35.68, longitude: 139.7 },
  { label: "NaN", latitude: "x", longitude: 121 },
  null, 5, "str",
]), []);
assert.equal(SP.sanitizePlaces([{ label: "x", tag: "evil", latitude: 14, longitude: 121 }])[0].tag, "other");
assert.equal(SP.sanitizePlaces([{ label: "x".repeat(500), latitude: 14, longitude: 121 }])[0].label.length, SP.MAX_LABEL_LENGTH);
assert.equal(SP.sanitizePlaces([{ id: "<script>", label: "x", latitude: 14, longitude: 121 }])[0].id.startsWith("place-"), true);
assert.equal(SP.sanitizePlaces(Array.from({ length: 50 }, (_, i) => ({ label: "p" + i, latitude: 14, longitude: 121 }))).length, SP.MAX_PLACES);
const dupes = SP.sanitizePlaces([{ id: "same", label: "a", latitude: 14, longitude: 121 }, { id: "same", label: "b", latitude: 14, longitude: 121 }]);
assert.notEqual(dupes[0].id, dupes[1].id);
assert.equal(SP.sanitizePlaces([{ label: "Kalayaan", latitude: 11.05, longitude: 114.29 }]).length, 1, "Kalayaan Islands accepted");
ok("places: coordinates rounded to 2 decimals (~1 km), control characters stripped, outside-PH/invalid entries dropped, unknown tag -> other, label capped, unsafe/duplicate ids replaced, max 20");

// 2. Backup round trip
const backup = SP.placesBackup([p], new Date("2026-11-25T00:00:00Z"));
const parsed = JSON.parse(backup);
assert.deepEqual(Object.keys(parsed), ["app", "kind", "version", "exportedAt", "places"]);
assert.deepEqual(parsed.places, [{ label: "Lola's house", tag: "family", latitude: 11.24, longitude: 125 }], "backup holds only what the visitor saved");
const restored = SP.parsePlacesBackup(backup);
assert.equal(restored.length, 1); assert.notEqual(restored[0].id, "a", "fresh ids on restore");
assert.equal(SP.parsePlacesBackup("not json"), null);
assert.equal(SP.parsePlacesBackup(JSON.stringify({ places: [] })), null, "needs the DisasterPH marker");
assert.equal(SP.parsePlacesBackup("x".repeat(300_000)), null, "size cap");
assert.equal(SP.mergePlaces([p], restored).length, 1, "same name and spot not duplicated");
assert.equal(SP.mergePlaces([p], [{ ...restored[0], label: "Tita" }]).length, 2);
ok("backup: small JSON with only label/tag/coords/town; restore validates, refuses other files and oversized input, skips duplicates");

// 3. No "safe" wording anywhere a place status is shown
for (const lang of ["en", "fil"]) {
  const c = copy[lang];
  assert.equal(c.risk, undefined, `${lang}: old 'Area looks clear' strings removed`);
  for (const [k, v] of Object.entries(c.places)) {
    if (typeof v !== "string" || k === "caveat" || k === "noEvents") continue;
    assert.doesNotMatch(v, /\bsafe\b|ligtas|all.clear|no threat/i, `${lang}.places.${k}`);
  }
  assert.match(c.places.caveat, lang === "en" ? /cannot tell you whether the people there are okay/ : /Hindi nito masasabi kung maayos ang mga tao roon/);
  assert.match(c.places.noEvents, lang === "en" ? /not an all-clear/ : /Hindi ito abiso na ligtas na/);
  assert.match(c.disclaimer, lang === "en" ? /not a government service.*PAGASA, PHIVOLCS, NDRRMC.*DRRMO.*911/ : /Hindi serbisyo ng gobyerno.*PAGASA, PHIVOLCS, NDRRMC.*DRRMO.*911/);
}
const none = computePlaceRisk(p, []);
assert.equal(none.riskLevel, "none");
assert.doesNotMatch(none.matchingSummary, /safe|no active/i);
ok("wording: 'Area looks clear'/'Mukhang ligtas ang lugar' removed; place status says 'near', never safe; caveat and not-an-all-clear in EN and FIL; disclaimer names the agencies and 911");

// 4. Typhoon wind signals now count for saved places (alerts and the area filter agree)
const rosal = JSON.parse(readFileSync(new URL("./fixtures/rosal-incident.json", import.meta.url), "utf8"));
const now = Date.now(); rosal.started_at = new Date(now - 3600e3).toISOString(); rosal.updated_at = rosal.started_at;
const aparri = SP.createPlace({ label: "Tito (Aparri)", tag: "family", latitude: 18.36, longitude: 121.64 });
const cebu = SP.createPlace({ label: "Cebu", tag: "family", latitude: 10.32, longitude: 123.89 });
const risk = computePlaceRisk(aparri, [rosal]);
assert.equal(risk.nearbyIncidents.length, 1, "Cagayan under Signal 1, centre ~420 km away");
assert.equal(computePlaceRisk(cebu, [rosal]).nearbyIncidents.length, 0);
assert.equal(incidentInArea(rosal, { kind: "place", placeId: aparri.id }, [aparri]), true);
const alerts = evaluateAlertEngine([rosal], [risk], {}, now);
assert.equal(alerts.events.length, 1, "one new-warning alert");
const msgs = JSON.stringify(alerts);
assert.match(msgs, /is near Tito \(Aparri\)/); assert.doesNotMatch(msgs, /affects|critical for/);
ok(`typhoon: a saved place in a region under a wind signal is matched (area filter and alerts), others aren't; alert text says "near" (${(msgs.match(/"message":"[^"]*"/) ?? [""])[0]})`);

// 5. Town list
const towns = JSON.parse(readFileSync(new URL(ROOT_URL + "/src/data/ph-towns.json"), "utf8")).towns;
assert.ok(towns.length > 1600);
let offshore = 0;
for (const [name, prov, lat, lon] of towns) {
  assert.ok(name && prov && SP.inPhilippineBounds(lat, lon), name);
  assert.equal(SP.roundCoord(lat), lat); assert.equal(SP.roundCoord(lon), lon);
  if (locateRegion(lat, lon).offshore) offshore++;
}
const find = (n, pr) => towns.find((t) => t[0] === n && t[1] === pr);
assert.ok(find("Guiuan", "Eastern Samar") && find("City of Manila", "Metro Manila") && find("Basco", "Batanes") && find("Kalayaan", "Palawan"));
console.log(`   towns: ${towns.length}; points outside the simplified region outlines: ${offshore} (still matched to the nearest region)`);
ok(`town list: ${towns.length} cities/municipalities with province, all points inside the PH box and at 2 decimals; spot checks present`);

console.log(log.join("\n"));
console.log(`SAVED PLACES TESTS: ${log.length} passed`);
