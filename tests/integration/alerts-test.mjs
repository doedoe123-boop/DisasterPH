// Alert engine. Run: npm run test:integration -- alerts-test.mjs
import assert from "node:assert/strict";
const { evaluateAlertEngine, NEW_ALERT_MAX_AGE_MS } = await import(new URL(ROOT_URL + "/src/lib/alerts.ts").href);
const log = []; const ok = (m) => log.push("PASS " + m);

const now = Date.parse("2026-11-23T02:00:00Z");
const inc = (id, severity, hoursAgo) => {
  const t = new Date(now - hoursAgo * 3_600_000).toISOString();
  return { id, source: "PHIVOLCS", external_id: id, event_type: "earthquake", title: `T ${id}`, description: "", latitude: 10, longitude: 122, severity, region: "Central Visayas", started_at: t, updated_at: t, metadata: {} };
};

assert.equal(NEW_ALERT_MAX_AGE_MS, 6 * 3_600_000);
// Alerts are only for events near a saved place; one place watches every test event.
const place = (incs) => [{ place: { id: "p1", label: "Cebu City" }, monitoredIncidents: incs }];
const set1 = [inc("old", "warning", 30), inc("fresh", "warning", 1), inc("freshCrit", "critical", 5.9), inc("minor", "watch", 0.5)];
const r1 = evaluateAlertEngine(set1, place(set1), {}, now);
assert.deepEqual(r1.events.map((e) => `${e.incidentId}:${e.trigger}`).sort(), ["fresh:new-warning", "freshCrit:new-critical"]);
assert.ok(r1.snapshots.old && r1.snapshots.fresh, "old events are still recorded, just not alerted");
ok("first sight (event near a saved place): warning/critical events from the last 6 hours alert; a 30-hour-old warning and watch-level events do not (all are recorded)");

const set2 = [inc("old", "critical", 30)];
const r2 = evaluateAlertEngine(set2, place(set2), r1.snapshots, now);
assert.deepEqual(r2.events.map((e) => `${e.incidentId}:${e.trigger}`), ["old:escalation"]);
ok("escalation of a known event (warning -> critical) still alerts, whatever its age");

const set3 = [inc("fresh", "warning", 1)];
const r3 = evaluateAlertEngine(set3, place(set3), r1.snapshots, now);
assert.equal(r3.events.length, 0);
ok("no repeat alert for an event already seen");

console.log(log.join("\n"));
console.log(`ALERT TESTS: ${log.length} passed`);
