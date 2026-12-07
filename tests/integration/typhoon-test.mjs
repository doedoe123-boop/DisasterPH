// PAGASA tropical cyclone bulletins. Run: npm run test:integration -- typhoon-test.mjs
// Fixtures: archived PAGASA pages (see fixtures/PAGASA-FIXTURES.txt) and the live no-active page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const fx = (n) => readFileSync(new URL("./fixtures/" + n, import.meta.url), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);

const P = await mod("lib/ingest/pagasa.ts");
const { findProvinces, findRegions } = await mod("lib/geo/ph-provinces.ts");
const { incidentInArea } = await mod("lib/area.ts");
const store = await mod("lib/ingest/store.ts");
// Every source due again (pacing is per source since the snapshot change), as a fresh start.
const forceRefresh = () => { const st = store.exportStore(); store.importStore({ ...st, health: st.health.map((h) => ({ ...h, last_fetch_at: null })) }); store.setDataTime(0); };
const { ensureFreshData, pagasaFetchers, earthquakeFetchers, volcanoFetchers } = await mod("lib/ingest/scheduler.ts");
// Since map phase 3b the refresh reads M4+ bulletins; keep this test offline.
(await mod("lib/ingest/phivolcs-eq-bulletin.ts")).bulletinFetcher.fetch = async () => { throw new Error("offline test"); };
const { sourceInfo } = await mod("lib/source-info.ts");

// 1. Province matching
assert.deepEqual(findProvinces("Batanes and the northeastern portion of Babuyan Islands (Babuyan Is.)").map(({ province, region }) => ({ province, region })),
  [{ province: "Batanes", region: "Cagayan Valley" }, { province: "Cagayan", region: "Cagayan Valley" }]);
assert.deepEqual(findProvinces("Southern Leyte, Leyte, Northern Samar and Samar").map((m) => m.province), ["Southern Leyte", "Leyte", "Northern Samar", "Samar"]);
assert.deepEqual(findProvinces("South Cotabato and Cotabato City").map((m) => `${m.province}/${m.region}`), ["South Cotabato/SOCCSKSARGEN", "Cotabato City/BARMM"]);
assert.deepEqual(findRegions("Quezon City and the northern portion of Quezon including Polillo Islands"), ["National Capital Region", "CALABARZON"]);
assert.deepEqual(findRegions("Negros Occidental and Siquijor"), ["Negros Island Region"]);
assert.deepEqual(findRegions("Metro Manila, Bulacan"), ["National Capital Region", "Central Luzon"]);
assert.deepEqual(findProvinces("-"), []);
ok("province matcher: islands -> province (Babuyan -> Cagayan, Polillo -> Quezon), longest name wins (Southern Leyte, South Cotabato), cities kept apart (Quezon City, Cotabato City), 2024 Negros Island Region");

// 2. Bulletin state
assert.equal(P.readTcBulletinState(fx("pagasa-swb-2026-11-22-no-active.html")), "none");
assert.equal(P.readTcBulletinState(fx("pagasa-swb-2026-10-22-rosal.html")), "active");
ok("bulletin state: live 'no active' page -> none; archived Rosal page -> active");

// 3. Rosal (2026-10-22, bulletin #9, Signal 2 and 1)
const rosal = P.parseTcBulletins(fx("pagasa-swb-2026-10-22-rosal.html"));
assert.equal(rosal.unreadable, 0);
assert.equal(rosal.bulletins.length, 1);
const r = rosal.bulletins[0];
assert.deepEqual(
  { name: r.name, category: r.category, no: r.bulletinNo, issued: r.issuedAt, lat: r.latitude, lon: r.longitude, wind: r.maxWindKph, gust: r.gustKph },
  { name: "Rosal", category: "Super Typhoon", no: 9, issued: "2026-10-22T03:00:00.000Z", lat: 20.4, lon: 125.8, wind: 185, gust: 230 },
);
assert.equal(r.movement, "Moving West Northwestward at 20 km/h");
assert.match(r.headline, /^ROSAL FURTHER WEAKENS/);
assert.match(r.nextBulletin, /next advisory to be issued at 5:00 PM today/);
assert.equal(r.forecast.length, 5);
assert.match(r.forecast[0], /^Oct 22, 2026 08:00 PM - 330 km East of Itbayat, Batanes$/);
assert.deepEqual(r.signals.map((s) => s.level), [2, 1]);
assert.deepEqual(r.signals[0].luzon, ["Batanes and the northeastern portion of Babuyan Islands (Babuyan Is.)"]);
assert.deepEqual(r.signals[0].visayas, []);
assert.ok(r.whatToDo.length >= 3 && r.precautions.length >= 3, "PAGASA guidance for the highest signal");
assert.equal(r.pdfUrl, "https://pubfiles.pagasa.dost.gov.ph/tamss/weather/bulletin_rosal.pdf");
assert.equal(r.trackImageUrl, "https://pubfiles.pagasa.dost.gov.ph/tamss/weather/track_rosal.png");
assert.equal(r.signalsImageUrl, "https://pubfiles.pagasa.dost.gov.ph/tamss/weather/signals_rosal.png");
console.log("   Rosal signal 1 areas:", JSON.stringify(r.signals[1]));
ok("Rosal bulletin #9: name, category, issue time (11:00 AM PHT), centre 20.4N 125.8E, 185/230 km/h, movement, headline, next bulletin, 5 forecast positions, Signal 2 + 1 with areas, PAGASA guidance, PDF/track/signal links");

// 4. Inday (2026-07-09, Signal 1)
const inday = P.parseTcBulletins(fx("pagasa-swb-2026-07-09-inday.html")).bulletins[0];
assert.deepEqual({ name: inday.name, category: inday.category, no: inday.bulletinNo, lat: inday.latitude, lon: inday.longitude, top: inday.signals[0]?.level }, { name: "Inday", category: "Typhoon", no: 6, lat: 17.8, lon: 130.5, top: 1 });
ok("Inday bulletin #6 (July format) parses the same way: Typhoon, 17.8N 130.5E, Signal 1");

// 5. Incidents
const NOW = Date.parse("2026-10-22T04:00:00Z");
const [inc] = P.tcIncidents(rosal.bulletins, NOW);
assert.equal(inc.id, "PAGASA:tc-rosal");
assert.equal(inc.title, 'Super Typhoon "Rosal" — Wind Signal No. 2');
assert.equal(inc.severity, "warning");
assert.equal(inc.metadata.signal_number, 2);
assert.equal(inc.metadata.wind_speed_kph, 185);
assert.equal(inc.metadata.bulletin_stale, false);
assert.ok(inc.metadata.signal_regions.split("|").includes("Cagayan Valley"));
assert.ok(inc.metadata.signal_provinces.split("|").includes("Batanes"));
assert.equal(JSON.parse(inc.metadata.signals_json)[0].level, 2);
assert.equal(sourceInfo(inc).recordUrl, "https://pubfiles.pagasa.dost.gov.ph/tamss/weather/bulletin_rosal.pdf");
assert.equal(P.tcIncidents(rosal.bulletins, NOW + 10 * 3600e3)[0].metadata.bulletin_stale, true);
assert.deepEqual([0, 1, 2, 3, 5].map(P.tcSeverity), ["advisory", "watch", "warning", "critical", "critical"]);
console.log("   Rosal regions:", inc.metadata.signal_regions, "| provinces:", inc.metadata.signal_provinces, "| centre region:", inc.region);
ok("typhoon event: stable id per storm, title with highest signal, severity by signal (1 watch, 2 warning, 3+ critical), regions/provinces under signals, PDF as the record link, stale after 9 h");

// 6. Your area
assert.equal(incidentInArea(inc, { kind: "region", region: "Cagayan Valley" }, []), true, "Batanes is under a signal");
assert.equal(incidentInArea(inc, { kind: "region", region: "Central Visayas" }, []), false);
const basco = { id: "p", label: "Basco", tag: "family", latitude: 20.45, longitude: 121.97, createdAt: "" };
assert.equal(incidentInArea(inc, { kind: "place", placeId: "p" }, [basco]), true);
ok("Your area: a region under a wind signal includes the storm (even with its centre 400 km offshore); other regions don't; a saved place in Batanes does");

// 7. Hostile input
const bad = P.parseTcBulletins(`<a href="#tcwb-1" data-header="Tropical Cyclone Bulletin #1">x</a><div role="tabpanel" class="tab-pane" id="tcwb-1"><h3>Typhoon &quot;Test&quot;</h3><h5>Issued at 5:00 am, 01 November 2026</h5><div class="panel-heading">Location of Center</div><div class="panel-body"><p>somewhere (no coordinates)</p></div></div>`);
assert.deepEqual([bad.bulletins.length, bad.unreadable], [0, 1]);
const evil = P.parseTcBulletins(fx("pagasa-swb-2026-10-22-rosal.html").replace("https://pubfiles.pagasa.dost.gov.ph/tamss/weather/bulletin_rosal.pdf", "https://evil.example/x.pdf").replace(/https:\/\/pubfiles\.pagasa\.dost\.gov\.ph\/tamss\/weather\/bulletin_rosal\.pdf/g, "https://evil.example/x.pdf"));
assert.equal(evil.bulletins[0].pdfUrl, null);
ok("a tab without centre coordinates is skipped (counted unreadable); links off PAGASA hosts dropped");

// 8. Scheduler: storm ends -> removed; unreadable page -> last storm kept, flagged stale
earthquakeFetchers.phivolcs = async () => [];
volcanoFetchers.phivolcs = async () => ({ events: [], note: "" });
globalThis.fetch = async () => new Response(JSON.stringify({ events: [] }), { status: 200 });
let next = { events: P.tcIncidents(rosal.bulletins), note: 'Active: Super Typhoon "Rosal" (bulletin #9).', bulletin_state: "active" };
pagasaFetchers.bulletin = async () => next;
const typhoons = () => store.getIncidents().filter((i) => i.event_type === "typhoon");
forceRefresh(); await ensureFreshData();
assert.equal(typhoons().length, 1);
next = { events: [], note: "Part of the PAGASA bulletin could not be read. See the official bulletin.", bulletin_state: "active", uncertain: true };
forceRefresh(); await ensureFreshData();
assert.equal(typhoons().length, 1, "unreadable: last known storm kept");
assert.equal(typhoons()[0].metadata.bulletin_stale, true, "old (Oct 22) bulletin re-flagged stale");
next = { events: [], note: "No active tropical cyclone in the Philippine Area of Responsibility (PAGASA bulletin page).", bulletin_state: "none" };
forceRefresh(); await ensureFreshData();
assert.equal(typhoons().length, 0, "storm gone when PAGASA says none");
assert.equal(store.getSourceHealth().find((s) => s.source === "PAGASA").bulletin_state, "none");
ok("scheduler: storm shown while active; kept (flagged stale) when the page can't be read; removed when PAGASA says there is no active cyclone");

console.log(log.join("\n"));
console.log(`TYPHOON TESTS: ${log.length} passed`);
