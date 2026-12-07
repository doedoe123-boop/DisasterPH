// Advisory records (supabase/007_advisories.sql, src/lib/advisories/*): the
// SQL function against the real migration (PGlite), and end to end through a
// refresh run and the tsunami cron route.
// Run: npm run test:integration -- advisories
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { asRole, freshDb } from "./db.mjs";

// A clock that can be moved forward (Date.now and `new Date()`), for "later" runs.
let skew = 0;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { if (a.length === 0) super(RealDate.now() + skew); else super(...a); }
  static now() { return RealDate.now() + skew; }
};
const later = (ms) => { skew += ms; };

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

globalThis.__db = await freshDb({ migrations: ["005_incidents_snapshot.sql", "007_advisories.sql"] });
const db = globalThis.__db;
const R = await mod("lib/advisories/records.ts");
const { rainIncidents } = await mod("lib/ingest/pagasa-rain.ts");

const URL_SL = "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd";
const warning = (hazard, issuedAt = new Date().toISOString()) => ({
  kind: "warning", number: 4, office: "SLPRSD", weatherSystem: "Shearline", issuedAt,
  levels: [{ level: "ORANGE", areas: "Quezon, Rizal and Laguna", hazard }], body: [], advice: "TAKE APPROPRIATE ACTIONS.",
});
const ISSUED = new Date().toISOString();
const rainRows = (hazard, regions) => {
  const incs = rainIncidents("slprsd", URL_SL, warning(hazard, ISSUED), Date.now());
  if (regions) incs[0].metadata.warning_regions = regions;
  return R.advisoryRecords(incs);
};
const record = (rows, seenAt, endFeeds = []) =>
  asRole(db, "service_role", "select * from public.record_advisory_versions($1::jsonb, $2::timestamptz, $3::jsonb)", [JSON.stringify(rows), seenAt, JSON.stringify(endFeeds)]);
const rowsOf = async (key) => (await db.query("select * from public.advisories where product_key = $1 order by first_seen_at, id", [key])).rows;
const KEY = "PAGASA:rain-slprsd-orange";
const t = (min) => new RealDate(RealDate.parse("2026-12-03T06:00:00Z") + min * 60_000).toISOString();

// 1. Server-only
{
  for (const role of ["anon", "authenticated"]) {
    assert.match((await asRole(db, role, "select * from public.advisories")).error ?? "", /permission denied/);
    assert.match((await asRole(db, role, "select * from public.record_advisory_versions('[]'::jsonb, now(), '[]'::jsonb)")).error ?? "", /permission denied/);
  }
  ok("anon and authenticated can neither read advisories nor record them");
}

// 2. Unchanged version: only last_seen_at moves
const V1 = "FLOODING is threatening in low lying areas.";
{
  const a = await record(rainRows(V1), t(0));
  assert.deepEqual(a.rows[0], { inserted: 1, seen: 0, stale: 0, ended: 0 });
  const before = (await rowsOf(KEY))[0];
  const b = await record(rainRows(V1), t(3));
  assert.deepEqual(b.rows[0], { inserted: 0, seen: 1, stale: 0, ended: 0 });
  const rows = await rowsOf(KEY);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].last_seen_at.toISOString(), t(3));
  const withoutLastSeen = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => k !== "last_seen_at"));
  assert.deepEqual(withoutLastSeen(rows[0]), withoutLastSeen(before), "nothing else changed");
  ok("same version read again: one row, only last_seen_at moves");
}

// 3. New content: new row, the old one superseded
const V2 = "Serious FLOODING is expected in low lying areas.";
{
  const r = await record(rainRows(V2), t(6));
  assert.equal(r.rows[0].inserted, 1);
  const [old, cur] = await rowsOf(KEY);
  assert.equal(old.superseded_at.toISOString(), t(6));
  assert.equal(old.supersede_reason, "source");
  assert.equal(cur.superseded_at, null);
  assert.notEqual(cur.source_hash, old.source_hash);
  assert.equal(cur.is_parser_change, false);
  assert.match(old.official_text, /FLOODING is threatening/, "the old version keeps its own text");
  ok("new agency content: a new row, the previous version superseded (reason: source) and kept as it was");
}

// 4. Parser change only: a new row flagged, same source_hash; nothing for AI to redo
{
  const r = await record(rainRows(V2, "CALABARZON|NCR"), t(9));
  assert.equal(r.rows[0].inserted, 1);
  const rows = await rowsOf(KEY);
  const [prev, cur] = rows.slice(-2);
  assert.equal(cur.is_parser_change, true);
  assert.equal(cur.source_hash, prev.source_hash, "same agency content");
  assert.notEqual(cur.parsed_hash, prev.parsed_hash);
  assert.equal(prev.supersede_reason, "parser");
  const distinctSources = (await db.query("select count(distinct source_hash)::int as n from public.advisories where product_key = $1", [KEY])).rows[0].n;
  assert.equal(distinctSources, 2, "two agency versions in three rows");
  ok("parser-only change: new row flagged is_parser_change with the same source_hash (AI keyed on source_hash runs nothing); old row unchanged");
}

// 5. An older reading arriving late is not recorded as new
{
  const r = await record(rainRows("An older wording read before the latest one."), t(1));
  assert.deepEqual(r.rows[0], { inserted: 0, seen: 0, stale: 1, ended: 0 });
  ok("a reading older than the current version is skipped, not recorded as a new version");
}

// 6. Ending: only for feeds read completely
{
  const kept = await record([], t(12), []);
  assert.equal(kept.rows[0].ended, 0, "not read: nothing ended");
  const quake = R.advisoryRecords([{ id: "PHIVOLCS:q1", source: "PHIVOLCS", event_type: "earthquake", title: "M5.0", latitude: 12, longitude: 122, severity: "warning", region: "", started_at: t(0), updated_at: t(0), metadata: { magnitude: 5, bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/x/2026_1203_060000_B1.html" } }]);
  await record(quake, t(12));
  const ended = await record([], t(15), ["PAGASA_RAIN", "PHIVOLCS"]);
  assert.equal(ended.rows[0].ended, 1, "only the rain warning");
  const cur = (await rowsOf(KEY)).at(-1);
  assert.equal(cur.ended_at.toISOString(), t(15));
  assert.equal((await rowsOf("PHIVOLCS:q1"))[0].ended_at, null, "earthquake bulletins are never ended");
  ok("a complete read without the product ends it; no read ends nothing; earthquake bulletins are never ended");
}

// 7. Recorded rows never change
{
  const id = (await rowsOf(KEY))[0].id;
  const tries = [
    ["update public.advisories set official_text = 'edited' where id = $1", /cannot change/],
    ["update public.advisories set parsed = '{}'::jsonb where id = $1", /cannot change/],
    ["update public.advisories set last_seen_at = first_seen_at - interval '1 day' where id = $1", /cannot move back|check constraint/],
    ["update public.advisories set superseded_at = null, supersede_reason = null where id = $1", /set once/],
  ];
  for (const [sql, err] of tries) assert.match((await asRole(db, "service_role", sql, [id])).error ?? "", err, sql);
  ok("content columns are fixed once recorded; last_seen_at only moves forward; superseded_at and ended_at are set once");
}

// 8. Retention: versions unseen for 2 years go; current ones stay
{
  const [r] = rainRows("A very old wording.");
  await db.query(`insert into public.advisories (source, feed, product, product_key, title, official_text, parsed, parser_version, source_hash, parsed_hash, first_seen_at, last_seen_at, superseded_at, supersede_reason)
    values ('PAGASA','PAGASA_RAIN','rainfall_warning','PAGASA:old', 'old', 'old', '{}'::jsonb, 'x', $1, $1, now() - interval '3 years', now() - interval '3 years', now() - interval '3 years', 'source'),
           ('PAGASA','PAGASA_RAIN','rainfall_warning','PAGASA:old-current', 'old', 'old', '{}'::jsonb, 'x', $2, $2, now() - interval '3 years', now() - interval '3 years', null, null)`, [r.source_hash, r.parsed_hash]);
  for (let i = 0; i < 1500 && (await rowsOf("PAGASA:old")).length; i++) await record([], t(20));
  assert.equal((await rowsOf("PAGASA:old")).length, 0, "superseded and unseen for 3 years: deleted");
  assert.equal((await rowsOf("PAGASA:old-current")).length, 1, "a current version is kept");
  ok("retention: versions no longer current and unseen for 2 years are deleted; current ones are kept");
}

// 9. End to end: refresh runs and the tsunami route
{
  await db.exec("truncate public.advisories");
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-role-key-not-real";
  const SECRET = randomBytes(32).toString("base64url");
  process.env.CRON_SECRET = SECRET;
  globalThis.fetch = async () => { throw new Error("offline (fixture)"); }; // EONET etc.
  const S = await mod("lib/ingest/scheduler.ts");
  const store = await mod("lib/ingest/store.ts");
  // Every feed stubbed: only PAGASA rain and tsunami carry events here.
  S.earthquakeFetchers.phivolcs = async () => { throw new Error("offline (fixture)"); };
  S.earthquakeFetchers.usgs = async () => [];
  S.pagasaFetchers.bulletin = async () => ({ events: [], note: "No active tropical cyclone (fixture)", bulletin_state: "none" });
  S.volcanoFetchers.phivolcs = async () => { throw new Error("offline (fixture)"); };
  let tsunamiEvents = [];
  S.tsunamiFetchers.page = async () => ({ infos: [], events: tsunamiEvents, note: "fixture", uncertain: false });
  let rain = { mode: "ok", hazard: V1 };
  S.pagasaRainFetchers.pages = async () => {
    if (rain.mode === "fail") throw new Error("PAGASA unreachable (fixture)");
    const events = rain.mode === "none" ? [] : rainIncidents("slprsd", URL_SL, warning(rain.hazard, ISSUED), Date.now());
    return { events, failedParts: rain.mode === "partial" ? ["rain:nlprsd"] : [], note: "fixture", weatherAdvisoryState: "none", weatherAdvisory: null };
  };
  const warn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(" "));
  const consoleLog = console.log;
  console.log = () => {};
  const run = async () => { later(70_000); S.resetScheduler(); return S.refreshDueSources(); };
  const snapshotAt = async () => (await db.query("select generated_at from public.incidents_snapshot where id = 1")).rows[0]?.generated_at?.getTime() ?? null;
  const current = async () => (await db.query("select product_key, official_text, ended_at from public.advisories where superseded_at is null order by first_seen_at")).rows;

  try {
    store.resetStore();
    let r = await run();
    assert.equal(r.saved, true, "snapshot saved");
    let cur = await current();
    assert.deepEqual(cur.map((c) => [c.product_key, c.ended_at]), [[KEY, null]], "recorded on a complete read");

    rain = { mode: "fail" };
    r = await run();
    assert.equal(r.saved, true);
    cur = await current();
    assert.equal(cur[0].ended_at, null, "PAGASA failed: the warning is not ended");

    rain = { mode: "partial", hazard: "A partial read must not record this." };
    await run();
    cur = await current();
    assert.equal(cur.length, 1);
    assert.match(cur[0].official_text, /FLOODING is threatening/, "partial read: nothing recorded");
    assert.equal(cur[0].ended_at, null, "partial read: nothing ended");

    rain = { mode: "none" };
    await run();
    cur = await current();
    assert.ok(cur[0].ended_at, "complete read without the warning: ended");
    ok("refresh: complete read records; failed or partial read records and ends nothing; complete read without the product ends it");

    // Write failure: the snapshot is still saved.
    await db.exec("alter function public.record_advisory_versions(jsonb, timestamptz, jsonb) rename to record_advisory_versions_off");
    rain = { mode: "ok", hazard: "Written while the recorder is broken." };
    const savedBefore = await snapshotAt();
    r = await run();
    assert.equal(r.saved, true);
    assert.ok((await snapshotAt()) > savedBefore, "snapshot newer");
    assert.ok(warnings.some((w) => /\[advisories\] not recorded/.test(w)), "the failure is logged");
    await db.exec("alter function public.record_advisory_versions_off(jsonb, timestamptz, jsonb) rename to record_advisory_versions");
    ok("advisory write fails: the snapshot is still saved, the failure is logged");

    // Tsunami: recorded by the every-minute route.
    const route = await mod("app/api/cron/tsunami/route.ts");
    later(30_000);
    tsunamiEvents = [{ id: "PHIVOLCS:tsunami-2026-12-03-no1", source: "PHIVOLCS", external_id: "tsunami-2026-12-03-no1", event_type: "tsunami", title: "TSUNAMI ADVISORY · Eastern Samar", description: "", latitude: 11.5, longitude: 125.5, severity: "warning", region: "", started_at: ISSUED, updated_at: ISSUED,
      metadata: { tsunami_no: 1, tsunami_heading: "TSUNAMI ADVISORY", tsunami_issued_at: ISSUED, tsunami_areas: "Eastern Samar", action: "Stay away from the beach.", tsunami_url: "https://tsunami.phivolcs.dost.gov.ph/tsunami_bulletins/1.html" } }];
    const res = await route.GET(new Request("http://localhost/api/cron/tsunami", { headers: { authorization: `Bearer ${SECRET}` } }));
    assert.equal(res.status, 200);
    const tsu = (await db.query("select product, version_key, issued_at, source_url from public.advisories where product = 'tsunami_info'")).rows;
    assert.equal(tsu.length, 1);
    assert.equal(tsu[0].version_key, "No. 1");
    assert.equal(tsu[0].source_url, "https://tsunami.phivolcs.dost.gov.ph/tsunami_bulletins/1.html");
    ok("tsunami route (every minute): a tsunami bulletin is recorded on its own check, not only by the 3-minute refresh");
  } finally {
    console.warn = warn;
    console.log = consoleLog;
  }
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
