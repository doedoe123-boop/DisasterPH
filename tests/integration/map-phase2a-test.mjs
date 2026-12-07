// Map phase 2a: marker data for the map layers.
// Run: npm run test:integration -- map-phase2a-test.mjs
import assert from "node:assert/strict";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const L = await mod("lib/map-event-layers.ts");

const base = { source: "PHIVOLCS", title: "<b>x</b>", description: "d", region: "R", started_at: "2026-11-25T00:00:00Z", updated_at: "2026-11-25T00:00:00Z" };
const inc = (o) => ({ ...base, latitude: 10, longitude: 122, severity: "watch", metadata: {}, ...o });
const { quakes, statuses } = L.eventCollections([
  inc({ id: "q1", event_type: "earthquake", severity: "warning", metadata: { magnitude: 5.1 } }),
  inc({ id: "q2", event_type: "earthquake", metadata: {} }),
  ...[1, 2, 3, 4, 5].map((lv) => inc({ id: "v" + lv, event_type: "volcano", metadata: { alert_level: lv } })),
  inc({ id: "t1", event_type: "typhoon", metadata: { signal_number: 3 } }),
  inc({ id: "t2", event_type: "typhoon", metadata: {} }),
  inc({ id: "f1", event_type: "flood" }),
  inc({ id: "bad", event_type: "earthquake", latitude: NaN, metadata: { magnitude: 4 } }),
]);

// 1. Earthquakes: magnitude on the marker, size input, ring by severity
assert.equal(quakes.features.length, 2, "invalid coordinates skipped");
const { age, ...props } = quakes.features[0].properties;
assert.deepEqual(props, { id: "q1", mag: 5.1, label: "5.1", ring: "#fb923c", rank: 2 });
assert.ok(Number.isFinite(age) && age >= 0, "age in hours (phase 2b fading)");
assert.equal(quakes.features[1].properties.label, "EQ", "no magnitude -> 'EQ', never a made-up number");
assert.equal(quakes.features[1].properties.mag, null);
ok("earthquakes: magnitude written on the marker ('5.1'), used for size; missing magnitude shows 'EQ'; invalid coordinates skipped");

// 2. Volcanoes: triangle per alert level, number readable on every colour
const v = statuses.features.filter((f) => f.properties.type === "volcano").map((f) => f.properties);
assert.deepEqual(v.map((p) => p.label), ["1", "2", "3", "4", "5"]);
assert.deepEqual(v.map((p) => p.icon), ["ev-volcano-1", "ev-volcano-2", "ev-volcano-3", "ev-volcano-4", "ev-volcano-5"]);
assert.deepEqual(v.map((p) => p.textColor), ["#111827", "#111827", "#111827", "#ffffff", "#ffffff"], "white numbers on the dark reds");
assert.equal(new Set(L.VOLCANO_LEVEL_COLORS.slice(1)).size, 5, "five distinct level colours");
ok("volcanoes: triangle per PHIVOLCS alert level with the number on it (white on levels 4-5); five distinct colours");

// 3. Cyclones and others
const t = statuses.features.filter((f) => f.properties.type === "typhoon").map((f) => f.properties.label);
assert.deepEqual(t, ["3", "TC"], "signal number, or 'TC' when no signal is raised");
assert.equal(statuses.features.find((f) => f.properties.id === "f1").properties.label, "FL");
ok("tropical cyclones show the highest wind signal ('3'), 'TC' without one; other hazards a letter code");

// 4. Only ids and computed values go into the map (no feed text)
for (const f of [...quakes.features, ...statuses.features]) {
  assert.ok(!JSON.stringify(f.properties).includes("<b>"), "titles never reach the map layers");
}
assert.equal(L.QUAKE_SPLIT_ZOOM, 9);
ok("feature properties hold only ids and computed values (no titles or descriptions); quakes stop clustering at zoom 9");

console.log(log.join("\n"));
console.log(`MAP PHASE 2A TESTS: ${log.length} passed`);
