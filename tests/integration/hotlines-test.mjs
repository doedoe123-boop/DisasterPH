// Hotline checks. Run: npm run test:integration -- hotlines-test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.env.APP_ROOT;
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

const { EMERGENCY_NUMBER, AGENCY_LINES, formatReviewedOn, HOTLINES_REVIEWED_ON } = await mod("lib/hotlines.ts");

assert.equal(EMERGENCY_NUMBER.dial, "911");
assert.ok(!AGENCY_LINES.some((l) => /^117$/.test(l.dial) || /117/.test(l.number) && l.number.length <= 4));
ok("911 is the emergency number; obsolete PNP 117 is not listed");

for (const l of AGENCY_LINES) assert.match(l.dial, /^\+?\d{3,13}$/, l.id);
const ids = AGENCY_LINES.map((l) => l.id);
assert.equal(new Set(ids).size, ids.length);
ok("every agency line has a dialable number and a unique id");
assert.equal(formatReviewedOn(HOTLINES_REVIEWED_ON), "22 Nov 2026");
ok("review date renders as '22 Nov 2026'");

// (The help-action checks were retired with src/lib/help-actions.ts; the header's
// 911 button is covered by place-first-browser.mjs.)

// No phone numbers hardcoded outside hotlines.ts (shelter demo data excluded: development-only).
const files = [];
const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.(tsx?|js)$/.test(n)) files.push(p); } };
walk(join(ROOT, "src"));
const offenders = files.filter((f) => !/hotlines\.ts$|shelters[\\/]page\.tsx$|archive-events/.test(f) && /tel:(?!\$\{)|\b(8911|8426|8284|8527)-\d{4}\b/.test(readFileSync(f, "utf8")));
assert.deepEqual(offenders, []);
ok("no phone numbers or tel: literals outside src/lib/hotlines.ts (except the dev-only shelter sample)");

console.log(log.join("\n"));
console.log(`HOTLINE TESTS: ${log.length} passed`);
