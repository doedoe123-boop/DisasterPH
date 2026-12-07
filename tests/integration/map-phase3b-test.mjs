// Map phase 3b: background reading of PHIVOLCS bulletins for M4+ earthquakes.
// Run: npm run test:integration -- map-phase3b-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const B = await mod("lib/ingest/phivolcs-eq-bulletin.ts");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/";
const DIR = new URL("./fixtures/eq-bulletins/", import.meta.url);
const real = B.parseEqBulletin(B.decodeBulletin(readFileSync(new URL("2026_1124_232954_B2F.html", DIR))), BASE + "x.html");

const quake = (n, mag, minutesAgo, file = `2026_1125_${String(n).padStart(6, "0")}_B1.html`) => ({
  id: `PHIVOLCS:q${n}`, source: "PHIVOLCS", external_id: `q${n}`, event_type: "earthquake", title: `M${mag}`, description: "",
  latitude: 10, longitude: 122, severity: "watch", region: "r",
  started_at: new Date(Date.now() - minutesAgo * 60e3).toISOString(), updated_at: new Date().toISOString(),
  metadata: { magnitude: mag, bulletin_url: BASE + file },
});

let calls = [], active = 0, peak = 0, delay = 10, failing = new Set();
B.bulletinFetcher.fetch = async (url) => {
  calls.push(url); active++; peak = Math.max(peak, active);
  await sleep(delay);
  active--;
  if (failing.has(url)) throw new Error("PHIVOLCS down");
  return real;
};
const warn = console.warn; console.warn = () => {};

// 1. Only M4+ PHIVOLCS quakes with a bulletin; details merged into metadata
B.clearEqBulletinCache(); calls = [];
const events = [quake(1, 5.1, 10), quake(2, 3.9, 5), { ...quake(3, 4.5, 3), source: "USGS" }, { ...quake(4, 4.2, 2), metadata: { magnitude: 4.2 } }, { ...quake(5, 6, 1), event_type: "volcano" }];
let out = await B.enrichQuakesWithBulletins(events);
assert.deepEqual(calls, [BASE + "2026_1125_000001_B1.html"], "only the M4+ PHIVOLCS quake with a bulletin link");
assert.equal(out[0].metadata.eq_bulletin_loaded, true);
assert.equal(out[0].metadata.eq_expecting_damage, true);
assert.match(out[0].metadata.eq_reported_intensities, /^5\|Barbaza/);
assert.equal(out[0].metadata.magnitude, 5.1, "list data kept");
for (const i of [1, 2, 3, 4]) assert.deepEqual(out[i], events[i], "others untouched");
assert.equal(events[0].metadata.eq_bulletin_loaded, undefined, "input not mutated");
ok("M4.0+ PHIVOLCS earthquakes get felt intensities and damage/aftershock expectation merged in; M3.9, USGS, no-link and non-quakes untouched; input not mutated");

// 2. Cache: the next refresh reads nothing again
calls = [];
out = await B.enrichQuakesWithBulletins(events);
assert.deepEqual(calls, []);
assert.equal(out[0].metadata.eq_bulletin_loaded, true);
ok("cached bulletins are reused on the next refresh (no new requests)");

// 3. Revised bulletin (new file name) is read again
calls = [];
await B.enrichQuakesWithBulletins([quake(1, 5.1, 10, "2026_1125_000001_B2F.html")]);
assert.deepEqual(calls, [BASE + "2026_1125_000001_B2F.html"]);
ok("a revised bulletin (B1 -> B2F) is a new URL and is read");

// 4. Newest first, capped per refresh, three at a time
B.clearEqBulletinCache(); calls = []; peak = 0;
const many = Array.from({ length: 20 }, (_, n) => quake(100 + n, 4.5, 200 - n * 5));
out = await B.enrichQuakesWithBulletins(many);
assert.equal(calls.length, B.BACKGROUND_MAX_NEW, "at most 12 new per refresh");
assert.ok(peak <= 3, "three at a time: " + peak);
const newest = [...many].sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)).slice(0, 12).map((q) => q.metadata.bulletin_url).sort();
assert.deepEqual([...calls].sort(), newest, "the newest quakes first");
assert.equal(out.filter((q) => q.metadata.eq_bulletin_loaded).length, 12);
calls = [];
await B.enrichQuakesWithBulletins(many);
assert.equal(calls.length, 8, "the rest on the next refresh");
ok(`of 20 new M4+ quakes, the 12 newest are read (at most ${peak} at a time); the other 8 on the next refresh`);

// 5. Time budget: slow bulletins don't hold up the refresh; they land in the cache
B.clearEqBulletinCache(); calls = []; delay = 400;
const t0 = Date.now();
out = await B.enrichQuakesWithBulletins([quake(200, 5, 1)], { budgetMs: 100 });
const took = Date.now() - t0;
assert.ok(took < 300, "returned after the budget: " + took);
assert.equal(out[0].metadata.eq_bulletin_loaded, undefined, "not merged yet");
await sleep(450);
calls = [];
out = await B.enrichQuakesWithBulletins([quake(200, 5, 1)], { budgetMs: 100 });
assert.deepEqual(calls, [], "finished in the background; no second request");
assert.equal(out[0].metadata.eq_bulletin_loaded, true);
delay = 10;
assert.equal(B.BACKGROUND_BUDGET_MS, 2500);
ok(`a slow bulletin doesn't hold up the refresh (returned in ${took} ms with the 100 ms test budget; 2.5 s in production) and is merged on the next one`);

// 6. Failures: the quake stays as listed; retried only after 5 minutes
B.clearEqBulletinCache(); calls = [];
const bad = quake(300, 5.5, 1);
failing.add(bad.metadata.bulletin_url);
out = await B.enrichQuakesWithBulletins([bad]);
assert.deepEqual(out[0], bad);
calls = [];
await B.enrichQuakesWithBulletins([bad]);
assert.deepEqual(calls, [], "unreadable bulletin not retried on every refresh");
ok("an unreadable bulletin leaves the earthquake as listed and isn't retried on every refresh");

// 7. The scheduler uses it, and a failure there never fails the earthquake source
const sched = readFileSync(new URL(ROOT_URL + "/src/lib/ingest/scheduler.ts"), "utf8");
assert.match(sched, /await enrichQuakesWithBulletins\(listed\)\.catch\(\(\) => listed\)/);
ok("the 3-minute earthquake refresh merges bulletins, falling back to the plain list on any error");

console.warn = warn;
console.log(log.join("\n"));
console.log(`MAP PHASE 3B TESTS: ${log.length} passed`);
