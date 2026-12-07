// "None" only from a recent successful read: tab badges' rule and the status line.
// Run: npm run test:integration -- source-freshness-test.mjs
import assert from "node:assert/strict";

const F = await import(new URL(ROOT_URL + "/src/lib/source-freshness.ts").href);
const S = await import(new URL(ROOT_URL + "/src/lib/status-strip.ts").href);
const log = [];
const ok = (m) => log.push("PASS " + m);

const NOW = Date.parse("2026-11-30T05:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();
const src = (source, min, extra = {}) => ({
  source, status: "healthy", last_fetch_at: ago(min), last_success_at: min == null ? null : ago(min), latency_ms: 100, notes: "", ...extra,
});
const all = (over = {}) => [
  src("PAGASA", 2, { bulletin_state: "none" }),
  src("PAGASA_RAIN", 2),
  src("PHIVOLCS", 2),
  src("PHIVOLCS_VOLCANO", 2),
  src("PHIVOLCS_TSUNAMI", 1),
  src("EONET", 2),
].map((s) => ({ ...s, ...(over[s.source] ?? {}) }));
const text = (sources) => S.statusText([], sources, "en", NOW);

// Helpers
{
  assert.equal(F.readRecently(all(), "PAGASA", NOW), true);
  assert.equal(F.readRecently([src("PAGASA", 14)], "PAGASA", NOW), true);
  assert.equal(F.readRecently([src("PAGASA", 16)], "PAGASA", NOW), false);
  assert.equal(F.readRecently([src("PAGASA", null, { status: "unavailable" })], "PAGASA", NOW), false);
  assert.equal(F.readRecently([], "PAGASA", NOW), false);
  ok("readRecently: a success within 15 minutes counts; 16 minutes, never, or missing does not");
  assert.equal(F.noCycloneConfirmed(all(), NOW), true);
  assert.equal(F.noCycloneConfirmed(all({ PAGASA: { bulletin_state: "active" } }), NOW), false);
  assert.equal(F.noCycloneConfirmed(all({ PAGASA: { bulletin_state: undefined } }), NOW), false);
  assert.equal(F.noCycloneConfirmed(all({ PAGASA: { last_success_at: ago(120), status: "degraded" } }), NOW), false);
  ok("no cyclone confirmed only when PAGASA was read recently AND its bulletin page says none");
  assert.equal(F.noRainConfirmed(all(), NOW), true);
  assert.equal(F.noRainConfirmed(all({ PAGASA_RAIN: { status: "degraded" } }), NOW), false); // some pages unread
  assert.equal(F.noRainConfirmed(all({ PAGASA_RAIN: { last_success_at: ago(30) } }), NOW), false);
  ok("no rain confirmed only when every rainfall page was read in the last 15 minutes");
}

// Status line: the four cases from the review, plus an active bulletin we could not parse
{
  const current = text(all());
  assert.match(current, /No active tropical cyclone/);
  assert.match(current, /in the last 24 h/);
  ok(`all current: "${current}"`);

  const pagasaDown = text(all({ PAGASA: { status: "degraded", last_success_at: ago(120), bulletin_state: undefined } }));
  assert.doesNotMatch(pagasaDown, /No active tropical cyclone/);
  assert.match(pagasaDown, /PAGASA/);
  ok(`PAGASA failing for 2 hours: no "No active tropical cyclone" ("${pagasaDown}")`);

  const pagasaStale = text(all({ PAGASA: { last_success_at: ago(40) } })); // still "none" from 40 min ago
  assert.doesNotMatch(pagasaStale, /No active tropical cyclone/);
  ok("PAGASA's last 'none' is 40 minutes old: not repeated as current");

  const quakesOld = text(all({ PHIVOLCS: { last_success_at: ago(40), status: "delayed" } }));
  assert.doesNotMatch(quakesOld, /earthquakes? M4\.0\+ in the last 24 h/);
  ok(`earthquakes read 40 minutes ago: no earthquake count claimed ("${quakesOld}")`);

  const never = text(all({ PAGASA: { status: "unavailable", last_success_at: null, bulletin_state: undefined }, PHIVOLCS: { status: "unavailable", last_success_at: null } }));
  assert.doesNotMatch(never, /No active tropical cyclone/);
  assert.doesNotMatch(never, /in the last 24 h/);
  ok(`never fetched: neither claim ("${never}")`);

  const activeUnparsed = text(all({ PAGASA: { bulletin_state: "active" } }));
  assert.doesNotMatch(activeUnparsed, /No active tropical cyclone/);
  ok("PAGASA says a bulletin is active but no cyclone could be read: not 'No active tropical cyclone'");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
