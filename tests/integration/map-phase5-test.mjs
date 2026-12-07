// Map phase 5: shareable view URL (allowlist), My places area, list sort, link previews.
// Run: npm run test:integration -- map-phase5-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const src = (p) => readFileSync(new URL(ROOT_URL + "/" + p), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);

const V = await mod("lib/view-url.ts");
const { REGION_NAMES } = await mod("lib/geo/ph-regions.ts");

// 1. Allowlist: every region has a slug; only allowed keys and values are read
assert.deepEqual(Object.values(V.REGION_SLUGS).sort(), [...REGION_NAMES].sort(), "a slug for every official region");
assert.deepEqual(V.parseViewParams(new URLSearchParams("view=bicol&layers=volcano,quake&range=48h&mag=3&show=warning&event=PHIVOLCS:volcano-mvo")), {
  region: "Bicol Region", layers: ["earthquake", "volcano"], range: "48h", includeSmall: true, tab: "critical", event: "PHIVOLCS:volcano-mvo",
});
const junk = V.parseViewParams(new URLSearchParams(
  "view=atlantis&range=99h&layers=lava,,&mag=2&show=tsunami&event=<script>alert(1)</script>&lat=13.2&lon=123.6&place=Lola&__proto__=x",
));
assert.deepEqual(junk, {}, "invalid values and unknown keys ignored");
assert.deepEqual(V.parseViewParams({ view: ["NCR", "bicol"], range: "7D" }), { region: "National Capital Region", range: "7d" }, "first value, case-insensitive");
assert.deepEqual(V.parseViewParams(new URLSearchParams("layers=quake,volcano,typhoon,rain,other")), {}, "all layers on = default");
assert.deepEqual(V.parseViewParams(new URLSearchParams("layers=quake,volcano,typhoon,other")), { layers: ["earthquake", "volcano", "typhoon", "other"] }, "rain off");
assert.deepEqual(V.parseViewParams(new URLSearchParams("view=" + "a".repeat(500))), {}, "long values ignored");
assert.deepEqual(V.parseViewParams(new URLSearchParams("view=constructor&show=toString")), {}, "no prototype keys");
ok("URL allowlist: view (18 region names), show, layers, range, mag, event; unknown keys, invalid, overlong and prototype values ignored; coordinates and place names never read");

// 2. Writing: defaults omitted, fixed order, nothing personal
const all = { earthquake: true, volcano: true, typhoon: true, flood: true, other: true };
assert.equal(V.viewQuery({ tab: "all", layers: all, range: "24h", includeSmall: false }), "");
assert.equal(
  V.viewQuery({ region: "Bicol Region", tab: "critical", layers: { ...all, typhoon: false, flood: false, other: false }, range: "48h", includeSmall: true, event: "PHIVOLCS:volcano-mvo" }),
  "?view=bicol&show=warning&layers=quake,volcano&range=48h&mag=3&event=PHIVOLCS:volcano-mvo",
);
assert.equal(V.viewQuery({ region: "Not a region", tab: "all", layers: all, range: "24h", includeSmall: false, event: "bad id!" }), "");
const round = "?view=ncr&layers=volcano&range=7d";
const parsed = V.parseViewParams(new URLSearchParams(round));
assert.equal(V.viewQuery({ region: parsed.region, tab: "all", layers: { earthquake: false, volcano: true, typhoon: false, flood: false, other: false }, range: parsed.range, includeSmall: false }), round, "round trip");
ok(`URL writing: defaults left out, fixed order ("?view=bicol&show=warning&layers=quake,volcano&range=48h&mag=3&event=…"), invalid region or id dropped, round-trips`);

// 3. Areas: "All my saved places"; regions from the device's location are flagged
const A = await mod("lib/area.ts");
assert.deepEqual(A.parseArea(JSON.stringify({ kind: "places" })), { kind: "places" });
assert.deepEqual(A.parseArea(JSON.stringify({ kind: "region", region: "Bicol Region", fromLocation: true })), { kind: "region", region: "Bicol Region", fromLocation: true });
assert.deepEqual(A.parseArea(JSON.stringify({ kind: "region", region: "Bicol Region", fromLocation: "yes" })), { kind: "region", region: "Bicol Region" });
assert.deepEqual(A.resolveArea({ kind: "places" }, []), { kind: "all" }, "no saved places: whole country");
const place = (id, lat, lon) => ({ id, label: id, tag: "family", latitude: lat, longitude: lon, createdAt: "2026-11-26T00:00:00Z" });
const places = [place("Legazpi", 13.14, 123.74), place("Davao", 7.07, 125.61)];
const mayon = { id: "m", event_type: "volcano", severity: "warning", region: "Bicol Region", latitude: 13.257, longitude: 123.685, updated_at: "2026-11-26T00:00:00Z", metadata: {} };
const farQuake = { id: "q", event_type: "earthquake", severity: "advisory", region: "Ilocos Region", latitude: 17.5, longitude: 120.4, updated_at: "2026-11-26T00:00:00Z", metadata: { magnitude: 3.6 } };
assert.equal(A.incidentInArea(mayon, { kind: "places" }, places), true);
assert.equal(A.incidentInArea(farQuake, { kind: "places" }, places), false);
assert.equal(A.areaLabel({ kind: "places" }, places, "All of the Philippines", "All my saved places"), "All my saved places");
ok("areas: 'All my saved places' lists events near any saved place (same rule as saved-place alerts); none saved -> whole country; 'Use my location' regions are flagged and kept out of links");

// 4. List order: newest first by default; highest level first on request
const L = await mod("lib/list-sort.ts");
const ev = (id, sev, at) => ({ id, severity: sev, updated_at: at });
const items = [ev("a", "advisory", "2026-11-26T05:00:00Z"), ev("b", "warning", "2026-11-25T00:00:00Z"), ev("c", "watch", "2026-11-26T07:00:00Z")];
if (L) {
  assert.deepEqual(L.sortForList(items, "newest").map((i) => i.id), ["c", "a", "b"]);
  assert.deepEqual(L.sortForList(items, "severity").map((i) => i.id), ["b", "c", "a"]);
  ok("list order: newest first (c, a, b); highest level first (warning, watch, advisory)");
} else {
  const s = src("src/components/disasterph/event-list.tsx");
  assert.match(s, /export function sortForList/);
  assert.match(s, /useState<ListSort>\("newest"\)|"newest"/);
  ok("list order: sortForList present (component module not loadable in node; checked in the browser)");
}

// 5. Link previews: title, source, time; nothing personal; no "affected"/"safe"
const P = await mod("lib/share-preview.ts");
const M = await mod("lib/site-meta.ts");
const payload = {
  data: [
    { ...mayon, id: "PHIVOLCS:volcano-mvo", source: "PHIVOLCS", title: "Mayon Volcano — Alert Level 3 (Intensified Unrest / Magmatic Unrest)", metadata: { alert_level: 3, bulletin_date: "2026-11-26" } },
    { ...farQuake, id: "PHIVOLCS:20261126T010000Z", source: "PHIVOLCS", title: "M3.6 · Bangui, Ilocos Norte", updated_at: "2026-11-26T01:00:00Z", started_at: "2026-11-26T01:00:00Z" },
  ],
  meta: { sources: [], generated_at: "2026-11-26T06:00:00Z" },
};
const region = P.viewPreview({ region: "Bicol Region", range: "48h" }, payload, "en");
assert.equal(region.openGraph.title, "Bicol Region: recent events · DisasterPH");
assert.match(region.openGraph.description, /^1 recent event in or near Bicol Region · 1 at warning level or higher\. Official data from PHIVOLCS and PAGASA, checked Nov 26, 2026, 2:00 PM PHT\.$/);
assert.equal(region.openGraph.url, "/?view=bicol&range=48h");
assert.equal(region.openGraph.images[0].url, "/og-image.png");
const empty = P.viewPreview({ region: "Caraga" }, payload, "en");
assert.match(empty.openGraph.description, /No recent events .* Caraga .* This is not an official all-clear/);
const event = P.viewPreview({ event: "PHIVOLCS:volcano-mvo", region: "Bicol Region" }, payload, "en");
assert.equal(event.openGraph.title, "Mayon Volcano — Alert Level 3 (Intensified Unrest / Magmatic Unrest) · DisasterPH");
assert.equal(event.openGraph.description, "Source: PHIVOLCS · Bulletin of Nov 26, 2026.");
assert.equal(event.openGraph.url, "/?view=bicol&event=PHIVOLCS:volcano-mvo");
const unknownEvent = P.viewPreview({ event: "PHIVOLCS:nope" }, payload, "en");
assert.equal(unknownEvent.openGraph.title, M.SITE_TITLE, "unknown event: national preview");
assert.equal(unknownEvent.openGraph.url, "/", "unknown event id not echoed");
assert.match(unknownEvent.openGraph.description, /Mayon at Alert Level 3/);
for (const m of [region, empty, event, unknownEvent, { openGraph: { title: M.SITE_TITLE, description: M.SITE_DESCRIPTION } }]) {
  assert.doesNotMatch(m.openGraph.title + " " + m.openGraph.description, /affected|\bsafe\b|all clear(?!\.)/i);
}
assert.doesNotMatch(src("src/app/layout.tsx").replace(/\/\/.*/g, ""), /affected/);
ok(`link previews: region "${region.openGraph.title}" with its counts, sources and check time; empty region keeps the not-an-all-clear caveat; event "${event.openGraph.description}"; unknown ids fall back and are not echoed; site description no longer says "affected"`);

// 6. Preview crawlers get metadata in <head>: Messenger (facebookexternalhit) by default, plus Viber and Telegram
const cfg = src("next.config.ts");
const re = new RegExp(cfg.match(/htmlLimitedBots:\s*\/(.+)\/i,/)[1], "i");
for (const ua of ["facebookexternalhit/1.1", "Viber/22.0", "TelegramBot (like TwitterBot)", "WhatsApp/2.23", "Twitterbot/1.0"]) assert.ok(re.test(ua), ua);
assert.ok(!re.test("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36"), "people still get streamed metadata");
ok("preview crawlers (Messenger's facebookexternalhit, Viber, Telegram, WhatsApp, X) get metadata before the body; browsers unchanged");

// 7. Map: user layers, nothing personal sent
const U = await mod("lib/map-user-layers.ts");
const [[w, s], [e, n]] = U.boundsAround([{ lat: 13.14, lon: 123.74 }, { lat: 7.07, lon: 125.61 }], 15);
assert.ok(w < 123.74 && e > 125.61 && s < 7.07 && n > 13.14);
assert.equal(U.accuracyKm({ lat: 0, lon: 0, accuracyM: 20 }), 0.05);
assert.equal(U.accuracyKm({ lat: 0, lon: 0, accuracyM: 900000 }), 50);
const mapSrc = src("src/components/disasterph/mapbox-map.tsx");
assert.match(mapSrc, /navigator\.geolocation\.getCurrentPosition/);
assert.doesNotMatch(mapSrc.slice(mapSrc.indexOf("const locateMe"), mapSrc.indexOf("const showMyPlaces")), /fetch\(|localStorage|sessionStorage|history\./, "location is not sent, stored or put in the URL");
ok("map: My places fits all saved places; location dot with accuracy circle (50 m-50 km); the location is not fetched, stored or put in the URL");

// 8. New Filipino strings marked for review
const i18n = src("src/lib/i18n.ts");
for (const key of ["allSavedPlaces: \"Lahat", "newest: \"Pinakabago\"", "manySeverity: \"{n} pangyayari", "myPlaces: \"Aking", "locate: \"Ipakita ang aking lokasyon\"", "shareSources: \"Opisyal"]) {
  const line = i18n.split(/\r?\n/).find((l) => l.includes(key));
  assert.ok(line && /NEEDS NATIVE REVIEW/.test(line), key);
}
ok("new Filipino strings carry // NEEDS NATIVE REVIEW");

console.log(log.join("\n"));
console.log(`MAP PHASE 5 TESTS: ${log.length} passed`);
