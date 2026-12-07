// PHIVOLCS volcano alert levels. Run: npm run test:integration -- volcano-test.mjs
// Fixtures: real PHIVOLCS pages saved 2026-11-23, and the Smithsonian GVP Philippines list.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const fx = (n) => readFileSync(new URL("./fixtures/" + n, import.meta.url), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);

const V = await mod("lib/ingest/phivolcs-volcano.ts");
const store = await mod("lib/ingest/store.ts");
// Every source due again (pacing is per source since the snapshot change), as a fresh start.
const forceRefresh = () => { const st = store.exportStore(); store.importStore({ ...st, health: st.health.map((h) => ({ ...h, last_fetch_at: null })) }); store.setDataTime(0); };
const { ensureFreshData, volcanoFetchers, earthquakeFetchers } = await mod("lib/ingest/scheduler.ts");
const { sourceInfo } = await mod("lib/source-info.ts");
const list = fx("volcano-list-2026-11-23.html");

// 1. Alert level status line + bulletin links
const statuses = V.parseAlertLevelStatus(list);
assert.deepEqual(statuses, [
  { code: "tvo", name: "Taal", level: 1 }, { code: "kvo", name: "Kanlaon", level: 2 },
  { code: "mvo", name: "Mayon", level: 3 }, { code: "bvo", name: "Bulusan", level: 1 },
  { code: "pvo", name: "Pinatubo", level: 0 },
]);
const links = V.parseBulletinLinks(list);
assert.equal(links.mvo, "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15180&lang=en");
assert.deepEqual(Object.keys(links).sort(), ["bvo", "kvo", "mvo", "tvo"]);
assert.throws(() => V.parseAlertLevelStatus("<html>maintenance</html>"), /layout not recognised/);
ok("real list page: Taal 1, Kanlaon 2, Mayon 3, Bulusan 1, Pinatubo 0; latest English bulletin link per volcano; layout change throws");

// 2. Bulletins
const b = {
  mvo: V.parseVolcanoBulletin(fx("volcano-mvo-15180-en.html")),
  kvo: V.parseVolcanoBulletin(fx("volcano-kvo-15179-en.html")),
  bvo: V.parseVolcanoBulletin(fx("volcano-bvo-15181-en.html")),
  tvo: V.parseVolcanoBulletin(fx("volcano-tvo-15178-en.html")),
};
assert.deepEqual(
  { date: b.mvo.date, level: b.mvo.level, status: b.mvo.status, pdz: b.mvo.pdzRadiusKm, loc: b.mvo.location },
  { date: "2026-11-23", level: 3, status: "Intensified Unrest / Magmatic Unrest", pdz: 6, loc: "Province of Albay" },
);
assert.deepEqual(b.mvo.parameters, {
  Seismicity: "11 volcanic earthquakes; 3 rockfall signals",
  "Sulfur Dioxide Flux": "1902 tonnes / day (22 November 2026)",
  Plume: "Moderate emission; west-southwest and west-northwest drift",
  "Ground Deformation": "Inflation of the edifice with short-term deflation on the northeastern sector",
});
assert.deepEqual(b.mvo.prohibited, ["Entry into 6-kilometer radius Permanent Danger Zone (PDZ)", "Flying any aircraft close to the volcano"]);
assert.equal(b.mvo.hazards.length, 6);
assert.ok(b.mvo.hazards.includes("Pyroclastic density currents"));
assert.equal(b.kvo.level, 2); assert.equal(b.kvo.pdzRadiusKm, 4);
assert.equal(b.bvo.level, 1); assert.equal(b.bvo.pdzRadiusKm, 4);
assert.equal(b.tvo.level, 1); assert.equal(b.tvo.pdzRadiusKm, null, "Taal's PDZ is the island: no radius invented");
assert.match(b.tvo.prohibited[0], /Taal Volcano Island/);
assert.throws(() => V.parseVolcanoBulletin("<p>nothing</p>"), /layout not recognised/);
ok("real bulletins: Mayon level 3 with date, status, 4 monitoring values, 6 km PDZ, prohibitions, 6 hazards, province; Kanlaon/Bulusan 4 km PDZ; Taal no radius (island PDZ)");

// 3. Incidents
const NOW = Date.parse("2026-11-23T03:00:00Z");
const withUrls = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, { url: links[k], bulletin: v }]));
const incs = V.volcanoIncidents(statuses, withUrls, new Date(NOW).toISOString(), NOW);
assert.deepEqual(incs.map((i) => `${i.external_id}:${i.severity}`), ["volcano-tvo:advisory", "volcano-kvo:watch", "volcano-mvo:warning", "volcano-bvo:advisory"]);
const mayon = incs.find((i) => i.external_id === "volcano-mvo");
assert.equal(mayon.title, "Mayon Volcano — Alert Level 3 (Intensified Unrest / Magmatic Unrest)");
assert.deepEqual([mayon.latitude, mayon.longitude], [13.257, 123.685]);
assert.equal(mayon.started_at, "2026-11-22T16:00:00.000Z", "bulletin date at 00:00 PHT");
assert.equal(mayon.metadata.pdz_radius_km, 6);
assert.equal(mayon.metadata.bulletin_stale, false);
assert.match(mayon.description, /Should not be allowed: Entry into 6-kilometer radius Permanent Danger Zone/);
const info = sourceInfo(mayon);
assert.equal(info.publisher, "PHIVOLCS_VOLCANO");
assert.equal(info.recordUrl, links.mvo);
for (const i of incs) assert.ok(i.region && i.region.length > 0, i.external_id + " region");
console.log("   regions:", incs.map((i) => `${i.external_id}=${i.region}`).join(", "));
ok("Level 1+ volcanoes become events (Pinatubo at 0 does not): levels 1/2/3 -> advisory/watch/warning; GVP summit position; bulletin date; PDZ; credited to the PHIVOLCS volcano bulletin");

// 4. Conservative on disagreement and staleness
const raised = V.volcanoIncidents([{ code: "kvo", name: "Kanlaon", level: 3 }], { kvo: withUrls.kvo }, new Date(NOW).toISOString(), NOW)[0];
assert.equal(raised.metadata.alert_level, 3);
assert.equal(raised.severity, "warning");
assert.equal(raised.metadata.level_mismatch, true);
assert.equal(raised.metadata.pdz_radius_km, null, "old bulletin's 4 km PDZ not shown at a higher level");
assert.equal(raised.metadata.prohibited, null);
assert.match(raised.description, /latest daily bulletin \(2026-11-23\) was issued at Alert Level 2/);
const later = V.volcanoIncidents(statuses, withUrls, new Date(NOW).toISOString(), NOW + 3 * 86400000);
assert.ok(later.every((i) => i.metadata.bulletin_stale === true));
const noBulletin = V.volcanoIncidents([{ code: "mvo", name: "Mayon", level: 3 }], {}, new Date(NOW).toISOString(), NOW)[0];
assert.equal(noBulletin.metadata.bulletin_stale, true);
assert.equal(V.volcanoSeverity(4), "critical"); assert.equal(V.volcanoSeverity(5), "critical");
ok("level raised after the bulletin: higher level used, old PDZ/prohibitions dropped, note says to check PHIVOLCS; bulletins older than 2 days or missing are flagged stale; levels 4-5 critical");

// 5. GVP fixture cross-check of the hard-coded summit positions
const gvp = JSON.parse(fx("gvp-philippines-2026-11-23.json")).features.map((f) => f.properties);
const byName = { Taal: "Taal", Kanlaon: "Kanlaon", Mayon: "Mayon", Bulusan: "Bulusan", Pinatubo: "Pinatubo", "Hibok-Hibok": "Camiguin" };
for (const v of Object.values(V.MONITORED_VOLCANOES)) {
  const g = gvp.find((p) => p.Volcano_Name === byName[v.name]);
  assert.ok(g, v.name);
  assert.equal(v.latitude, g.Latitude, v.name); assert.equal(v.longitude, g.Longitude, v.name);
}
ok("all 6 summit positions match the Smithsonian GVP data exactly");

// 6. Scheduler: volcano and earthquake events coexist; failure keeps last levels and re-flags staleness
earthquakeFetchers.phivolcs = async () => [{ id: "PHIVOLCS:q1", source: "PHIVOLCS", external_id: "q1", event_type: "earthquake", title: "Q", description: "", latitude: 10, longitude: 122, severity: "watch", region: "r", started_at: new Date().toISOString(), updated_at: new Date().toISOString(), metadata: { magnitude: 4.2 } }];
let volcanoUp = true;
const freshIncs = V.volcanoIncidents(statuses, withUrls, new Date().toISOString());
volcanoFetchers.phivolcs = async () => { if (!volcanoUp) throw new Error("PHIVOLCS volcano page returned 503"); return { events: freshIncs, note: "Alert levels: Taal 1, Kanlaon 2, Mayon 3, Bulusan 1, Pinatubo 0 (PHIVOLCS)." }; };
globalThis.fetch = async (u) => new Response(String(u).includes("pagasa") ? "<html>No Active Tropical Cyclone</html>" : JSON.stringify({ events: [] }), { status: 200 });
forceRefresh();
await ensureFreshData();
let all = store.getIncidents();
assert.equal(all.filter((i) => i.event_type === "volcano").length, 4);
assert.equal(all.filter((i) => i.event_type === "earthquake").length, 1);
let st = store.getSourceHealth().find((s) => s.source === "PHIVOLCS_VOLCANO");
assert.equal(st.status, "healthy");
assert.match(st.notes, /Pinatubo 0/);
volcanoUp = false;
forceRefresh();
await ensureFreshData();
all = store.getIncidents();
assert.equal(all.filter((i) => i.event_type === "volcano").length, 4, "last known levels kept");
assert.equal(all.filter((i) => i.event_type === "earthquake").length, 1, "earthquakes untouched");
st = store.getSourceHealth().find((s) => s.source === "PHIVOLCS_VOLCANO");
assert.equal(st.status, "degraded");
ok("scheduler: volcano and earthquake events (both PHIVOLCS) don't overwrite each other; on failure the last levels stay, status degraded, Level 0 listed in the note");

console.log(log.join("\n"));
console.log(`VOLCANO TESTS: ${log.length} passed`);
