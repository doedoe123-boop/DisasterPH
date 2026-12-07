// Time display checks. Run under a non-Philippine TZ to prove device time zone
// does not leak: TZ=America/New_York npm run test:integration -- --import ./hooks.mjs time-test.mjs
import assert from "node:assert/strict";

// Simulate a viewer outside the Philippines (Node applies TZ at runtime).
process.env.TZ = process.env.TEST_TZ ?? "America/New_York";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);
const { formatShortTime, formatDateTime, formatRelativeTime } = await mod("lib/incidents.ts");
const { formatPHT } = await mod("lib/source-info.ts");

const deviceOffset = new Date("2026-11-22T00:00:00Z").getTimezoneOffset();
assert.notEqual(deviceOffset, -480, "run this test with a non-PHT TZ");
assert.match(formatShortTime("2026-11-22T00:00:00Z"), /^8:00\s?AM PHT$/);
assert.match(formatDateTime("2026-11-22T00:00:00Z"), /^Nov 22, 2026, 8:00\s?AM PHT$/);
assert.match(formatDateTime("2026-11-21T20:30:00Z"), /^Nov 22, 2026, 4:30\s?AM PHT$/); // date rolls over in PH
assert.equal(formatPHT("2026-11-22T00:00:00Z"), formatDateTime("2026-11-22T00:00:00Z"));
ok(`with device TZ ${process.env.TZ ?? "(default)"} (offset ${deviceOffset} min), times render in PHT with a label, including date rollover`);
assert.equal(formatShortTime("garbage"), "—"); assert.equal(formatDateTime(""), "—");
ok("invalid timestamps render as '—' instead of 'Invalid Date'");

const now = Date.parse("2026-11-22T12:00:00Z");
const ago = (ms) => new Date(now - ms).toISOString();
const cases = [[20e3, "just now", "ngayon lang"], [5 * 60e3, "5m ago", "5 min ang nakalipas"], [9 * 3600e3, "9h ago", "9 oras ang nakalipas"], [3 * 86400e3, "3d ago", "3 araw ang nakalipas"], [-30 * 60e3, "in 30m", "sa loob ng 30 min"]];
for (const [ms, en, fil] of cases) {
  assert.equal(formatRelativeTime(ago(ms), "en", now), en);
  assert.equal(formatRelativeTime(ago(ms), "fil", now), fil);
}
ok("relative times in English and Filipino (just now / minutes / hours / days / future)");

console.log(log.join("\n"));
console.log(`TIME TESTS: ${log.length} passed`);
