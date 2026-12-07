// Map phase 2b: earthquake filters, status strip, layer info.
// Run: npm run test:integration -- map-phase2b-test.mjs
import assert from "node:assert/strict";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const F = await mod("lib/quake-filters.ts");
const S = await mod("lib/status-strip.ts");
const I = await mod("lib/layer-info.ts");
const L = await mod("lib/map-event-layers.ts");

const now = Date.parse("2026-11-26T06:00:00Z");
const ago = (h) => new Date(now - h * 3600e3).toISOString();
const q = (id, h, mag) => ({ id, event_type: "earthquake", source: "PHIVOLCS", title: id, started_at: ago(h), updated_at: ago(h), severity: "advisory", latitude: 10, longitude: 122, metadata: { magnitude: mag } });
const volcano = (name, level, h = 300) => ({ id: name, event_type: "volcano", source: "PHIVOLCS", title: `${name} Volcano — Alert Level ${level} (x)`, started_at: ago(h), updated_at: ago(h), severity: "watch", latitude: 13, longitude: 123, metadata: { alert_level: level } });

// 1. Filters: earthquakes only; boundaries; unknown magnitude kept
const pass = (i, r, small = false) => F.passesQuakeFilters(i, r, small, now);
assert.equal(pass(q("a", 0.5, 4), "1h"), true);
assert.equal(pass(q("a", 1.5, 4), "1h"), false);
assert.equal(pass(q("a", 23.9, 4), "24h"), true);
assert.equal(pass(q("a", 24.1, 4), "24h"), false);
assert.equal(pass(q("a", 160, 4), "7d"), true);
assert.equal(pass(q("a", 2, 3.4), "24h"), false, "M3.4 hidden by default");
assert.equal(pass(q("a", 2, 3.4), "24h", true), true, "shown when smaller quakes are included");
assert.equal(pass(q("a", 2, 3.5), "24h"), true, "M3.5 is the default floor");
assert.equal(pass({ ...q("a", 2, 4), metadata: {} }, "24h"), true, "unknown magnitude is never hidden");
assert.equal(pass(volcano("Mayon", 3, 999), "1h"), true, "volcano alert levels are never hidden by time");
assert.equal(pass({ ...volcano("x", 1), event_type: "typhoon" }, "1h"), true, "cyclones never hidden by time");
assert.equal(F.DEFAULT_QUAKE_RANGE, "24h");
assert.deepEqual(F.QUAKE_RANGES.map((r) => r.key), ["1h", "6h", "24h", "48h", "7d"]);
ok("filters: 1h/6h/24h/48h/7d (default 24h) and M3.5+ (option for M3.0+) apply to earthquakes only; unknown magnitude kept; volcanoes and cyclones never hidden");

// 2. Status strip: official values only
// Since the stale-source fix, "no cyclone" also needs PAGASA's bulletin page to say none (bulletin_state).
const sources = ["PHIVOLCS", "PHIVOLCS_VOLCANO", "PAGASA"].map((source) => ({ source, status: "healthy", last_success_at: ago(0), ...(source === "PAGASA" && { bulletin_state: "none" }) }));
const incidents = [volcano("Mayon", 3), volcano("Kanlaon", 2), volcano("Taal", 1), volcano("Bulusan", 1), q("q1", 2, 4.0), q("q2", 23, 5.1), q("q3", 25, 6.0), q("q4", 3, 3.9)];
const p = S.statusParts(incidents, sources, now);
assert.deepEqual(p.namedVolcanoes, [{ name: "Mayon", level: 3 }, { name: "Kanlaon", level: 2 }]);
assert.equal(p.levelOneCount, 2);
assert.equal(p.quakesM4Last24h, 2, "M4.0+ started within 24 h (not the M6.0 from 25 h ago, not M3.9)");
assert.deepEqual(p.cyclones, []);
assert.equal(p.cyclonesUnknown, false, "PAGASA healthy: 'No active tropical cyclone' is allowed");
const down = S.statusParts([], [{ source: "PAGASA", status: "unavailable", last_success_at: null }], now);
assert.equal(down.cyclonesUnknown, true, "PAGASA never read: no claim that there is no cyclone");
assert.equal(down.quakesUnknown, true);
const tc = S.statusParts([{ ...volcano("x", 1), id: "tc", event_type: "typhoon", source: "PAGASA", title: 'Typhoon "Rosal" — Wind Signal No. 2', metadata: { tc_name: "Rosal", signal_number: 2 } }], sources, now);
assert.deepEqual(tc.cyclones, [{ name: "Rosal", signal: 2 }]);
ok("status strip: volcanoes named from Level 2 with their PHIVOLCS level, Level 1 counted; M4.0+ quakes in 24 h; cyclone with its PAGASA signal; 'no cyclone' only when PAGASA was read");

// 3. Layer info: every layer has all four parts, in both languages, and no safety claims
for (const locale of ["en", "fil"]) {
  for (const key of ["earthquake", "volcano", "typhoon", "other"]) {
    const info = I.layerInfo(key, locale);
    for (const field of ["source", "updates", "limits", "ours"]) assert.ok(info[field] && info[field].length > 10, `${locale}.${key}.${field}`);
    assert.doesNotMatch(Object.values(info).join(" "), /\bsafe\b|ligtas|all.clear/i);
  }
}
assert.match(I.layerInfo("other", "en").limits, /Not monitored/);
ok("layer info: source, update frequency, limits and DisasterPH's own computations for every layer, EN and FIL; EONET marked not monitored");

// 4. Age on the map: older quakes carry their age for fading
const { quakes } = L.eventCollections([q("new", 0.2, 4), q("old", 30, 4)], now);
assert.deepEqual(quakes.features.map((f) => f.properties.age), [0.2, 30]);
ok("map data: each earthquake carries its age in hours (solid in the last hour, fainter after 1/6/24/48 h)");

console.log(log.join("\n"));
console.log(`MAP PHASE 2B TESTS: ${log.length} passed`);
