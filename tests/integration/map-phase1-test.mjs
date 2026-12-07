// Map Phase 1: tsunami pointer bands, event times, wording audit, no invented circles.
// Run: npm run test:integration -- map-phase1-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const src = (p) => readFileSync(new URL(ROOT_URL + "/" + p), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);

// 1. Tsunami pointer: PHIVOLCS local-tsunami bands, boundaries included
const T = await mod("lib/tsunami-check.ts");
const cases = [
  [6.4, 10, false], [6.5, 50, true], [6.5, 51, false], [6.9, 0, true],
  [7.0, 60, true], [7.0, 61, false], [7.4, 30, true],
  [7.5, 70, true], [7.5, 71, false], [8.0, 100, true], [8.0, 101, false], [9.1, 30, true],
  [NaN, 10, false], [7, -1, false],
];
for (const [m, d, want] of cases) assert.equal(T.inTsunamiCriteria(m, d), want, `M${m} D${d}`);
const quake = (m, d) => ({ event_type: "earthquake", metadata: { magnitude: m, depth_km: d } });
assert.equal(T.showTsunamiPointer(quake(6.9, 10)), true);
assert.equal(T.showTsunamiPointer(quake(6.9, null)), false, "no depth -> no sentence");
assert.equal(T.showTsunamiPointer({ event_type: "volcano", metadata: { magnitude: 7, depth_km: 5 } }), false);
assert.equal(T.PHIVOLCS_TSUNAMI_URL, "https://tsunami.phivolcs.dost.gov.ph/");
ok("tsunami pointer: PHIVOLCS bands (6.5-7 <=50 km, 7-7.5 <=60, 7.5-8 <=70, 8+ <=100), edges inclusive on depth, no depth -> no sentence, quakes only");

// 2. Times: date always present; volcano bulletins date-only
const E = await mod("lib/event-time.ts");
const now = Date.parse("2026-11-25T05:29:00Z");
const eq = { event_type: "earthquake", updated_at: "2026-11-24T23:29:54Z", metadata: {} };
assert.equal(E.eventTimeFull(eq, "en"), "Nov 25, 2026, 7:29 AM PHT");
assert.equal(E.eventTimeWithAge(eq, "en", { now }), "5h ago · Nov 25, 2026, 7:29 AM PHT");
assert.equal(E.eventTimeWithAge(eq, "en", { now, compact: true }), "5h ago · Nov 25");
const vo = { event_type: "volcano", updated_at: "2026-11-24T16:00:00Z", metadata: { bulletin_date: "2026-11-25" } };
assert.equal(E.eventTimeFull(vo, "en"), "Bulletin of Nov 25, 2026");
assert.equal(E.eventTimeFull(vo, "fil"), "Bulletin noong Nob 25, 2026");
assert.equal(E.eventTimeWithAge(vo, "en", { now }), "Bulletin of Nov 25, 2026");
assert.doesNotMatch(E.eventTimeWithAge(vo, "en", { now, compact: true }), /AM|PM|ago/);
const voNoBulletin = { ...vo, metadata: {} };
assert.match(E.eventTimeFull(voNoBulletin, "en"), /12:00 AM PHT/, "without a bulletin date the real fetch time is shown");
ok("times: '5h ago · Nov 25, 2026, 7:29 AM PHT'; compact '5h ago · Nov 25'; volcano bulletins 'Bulletin of Nov 25, 2026' with no clock time or age");

// 3. Wording audit over every user-facing string
const { copy } = await mod("lib/i18n.ts");
const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => typeof v === "string" ? [[p + k, v]] : v && typeof v === "object" ? flat(v, p + k + ".") : []);
// Allowed: sentences that deny safety ("not an all-clear", "cannot tell … okay").
const allowed = /not an? (official )?all-clear|cannot tell you whether|Hindi ito (opisyal na )?abiso na ligtas|Hindi nito masasabi|kumpirmasyon na ligtas|Kaligtasan|kaligtasan|hindi na ligtas/;
for (const lang of ["en", "fil"]) {
  for (const [k, v] of flat(copy[lang])) {
    if (allowed.test(v)) continue;
    assert.doesNotMatch(v, /\bsafe\b|not affected|no impact|\baffects?\b|all.clear|\bligtas\b|hindi apektado|walang epekto/i, `${lang}.${k}: ${v}`);
  }
}
const alertsSrc = src("src/lib/alerts.ts") + src("src/lib/plain-alert.ts") + src("src/lib/risk-summary.ts");
assert.doesNotMatch(alertsSrc.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, ""), /"[^"]*\b(safe|not affected|no impact|affects)\b[^"]*"/i);
assert.equal(copy.en.area.summaryMany, "{n} recent events in or near {area}");
ok(`wording audit: no 'safe', 'affect(s)', 'not affected', 'no impact', 'all clear' (EN) or 'ligtas', 'apektado', 'walang epekto' (FIL) in ${flat(copy.en).length + flat(copy.fil).length} strings except explicit not-an-all-clear caveats`);

// 4. No invented circles left in the map code
const map = src("src/components/disasterph/mapbox-map.tsx");
assert.doesNotMatch(map, /earthquakeImpactRadiusKm|windKph \* 0\.8|typhoon-wind/);
assert.match(map, /filter\(\(i\) => i\.event_type === "volcano"\)/);
assert.match(map, /google\.com\/maps\/search\/\?api=1&query=/);
ok("map: earthquake felt-area and typhoon wind circles removed; only PHIVOLCS danger zones drawn; popup has an Open in Google Maps link");

// 5. Filipino strings added in this phase are marked for review
const i18nSrc = src("src/lib/i18n.ts");
for (const key of ["openInMaps: \"Buksan", "title: \"Gabay sa mapa\"", "pointer: \"Wala pang Tsunami", "summaryMany: \"{n} kamakailang pangyayari sa loob"]) {
  const line = i18nSrc.split(/\r?\n/).find((l) => l.includes(key));
  assert.ok(line && /NEEDS NATIVE REVIEW/.test(line), key);
}
ok("new Filipino strings carry // NEEDS NATIVE REVIEW");

console.log(log.join("\n"));
console.log(`MAP PHASE 1 TESTS: ${log.length} passed`);
