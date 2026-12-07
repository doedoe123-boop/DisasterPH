// PAGASA source checks: bulletin-state parsing, no fabricated incidents,
// honest source health, and no "awaiting first fetch" race.
// Run: npm run test:integration -- pagasa-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);
const REAL_PAGE = readFileSync(new URL("./fixtures/pagasa-swb-2026-11-22-no-active.html", import.meta.url), "utf8");

const { readTcBulletinState, fetchPagasaEvents, PAGASA_TC_BULLETIN_URL } = await mod("lib/ingest/pagasa.ts");

// ── 1. Bulletin state parsing ──
assert.equal(readTcBulletinState(REAL_PAGE), "none");
ok("real PAGASA bulletin page (22 Nov 2026) -> 'none' (No Active Tropical Cyclone within the PAR)");
const shell = (body) => `<html><head><title>PAGASA</title><script>var x="No Active Tropical Cyclone within the Philippine Area of Responsibility";</script></head><body><nav>Tropical Cyclone Bulletin | Severe Wind</nav>${body}</body></html>`;
assert.equal(readTcBulletinState(shell("<h3>Tropical Cyclone Bulletin No. 7</h3><p>Typhoon ANGELO</p>")), "active");
assert.equal(readTcBulletinState(shell("<h3>TROPICAL CYCLONE BULLETIN #12</h3>")), "active");
ok("numbered Tropical Cyclone Bulletin -> 'active'");
assert.equal(readTcBulletinState(shell("<p>Page layout changed</p>")), "unknown");
ok("marker only inside <script> and a bare 'Tropical Cyclone Bulletin' nav link -> 'unknown' (not 'none', not 'active')");

// ── 2. Fetcher: no fabricated incidents; failures throw ──
const realFetch = globalThis.fetch;
const mockFetch = (status, body) => { globalThis.fetch = async (url) => { assert.equal(url, PAGASA_TC_BULLETIN_URL); return new Response(body, { status }); }; };
mockFetch(200, shell("<p>Tropical Cyclone Wind Signal No. 3 is raised when... (educational text)</p><p>Signal No. 4 means...</p>"));
let r = await fetchPagasaEvents();
assert.deepEqual(r.events, []); assert.equal(r.bulletin_state, "unknown"); assert.equal(r.uncertain, true);
ok("page mentioning 'Signal No. 3/4' creates NO incidents (old parser created fake typhoon alerts pinned to Manila)");
mockFetch(200, REAL_PAGE);
r = await fetchPagasaEvents();
assert.deepEqual(r.events, []); assert.equal(r.bulletin_state, "none"); assert.ok(!r.uncertain);
assert.match(r.note, /No active tropical cyclone/i);
ok("real page -> no incidents, bulletin_state 'none', explanatory note");
mockFetch(503, "busy");
await assert.rejects(fetchPagasaEvents(), /503/);
globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
await assert.rejects(fetchPagasaEvents(), /fetch failed/);
ok("HTTP 503 and network errors throw (no more silent 'healthy, 0 events')");
globalThis.fetch = realFetch;

// ── 3. Scheduler + source health ──
const store = await mod("lib/ingest/store.ts");
// Every source due again (pacing is per source since the snapshot change), as a fresh start.
const forceRefresh = () => { const st = store.exportStore(); store.importStore({ ...st, health: st.health.map((h) => ({ ...h, last_fetch_at: null })) }); store.setDataTime(0); };
const { ensureFreshData } = await mod("lib/ingest/scheduler.ts");
// Since map phase 3b the refresh reads M4+ bulletins; keep this test offline.
(await mod("lib/ingest/phivolcs-eq-bulletin.ts")).bulletinFetcher.fetch = async () => { throw new Error("offline test"); };
const usgsEmpty = () => new Response(JSON.stringify({ features: [] }), { headers: { "content-type": "application/json" } });
const eonetEmpty = () => new Response(JSON.stringify({ events: [] }), { headers: { "content-type": "application/json" } });
function routeFetch(pagasa) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("usgs.gov")) return usgsEmpty();
    if (u.includes("eonet")) return eonetEmpty();
    if (u.includes("pagasa")) return pagasa();
    throw new Error("unexpected url " + u);
  };
}
const pagasaHealth = () => store.getSourceHealth().find((s) => s.source === "PAGASA");

// 3a. concurrent first requests: the slow source is never "awaiting first fetch"
routeFetch(() => new Promise((res) => setTimeout(() => res(new Response(REAL_PAGE, { status: 200 })), 300)));
forceRefresh();
await Promise.all([ensureFreshData(), ensureFreshData(), ensureFreshData()]);
let h = pagasaHealth();
assert.equal(h.status, "healthy"); assert.equal(h.bulletin_state, "none"); assert.match(h.notes, /No active tropical cyclone/i);
ok("3 concurrent first requests all wait for the refresh: PAGASA healthy with bulletin_state 'none' (no 'unavailable' race)");

// 3b. unreadable page -> degraded, no bulletin claim
routeFetch(() => new Response(shell("<p>changed</p>"), { status: 200 }));
forceRefresh();
await ensureFreshData();
h = pagasaHealth();
assert.equal(h.status, "degraded"); assert.equal(h.bulletin_state, "unknown");
ok("unreadable bulletin page -> PAGASA 'degraded' with bulletin_state 'unknown'");

// 3c. outage -> failure recorded, bulletin state cleared
routeFetch(() => new Response("down", { status: 500 }));
forceRefresh();
await ensureFreshData();
h = pagasaHealth();
assert.equal(h.status, "degraded"); assert.equal(h.bulletin_state, undefined); assert.match(h.notes, /500/);
ok("PAGASA outage -> recorded as a failure ('degraded', error note), previous bulletin state cleared");
assert.equal(store.getIncidents().filter((i) => i.source === "PAGASA").length, 0);
ok("no PAGASA incidents from pages without a readable bulletin (fake-signal page, outage, unreadable page)");
globalThis.fetch = realFetch;

console.log(log.join("\n"));
console.log(`PAGASA TESTS: ${log.length} passed`);
