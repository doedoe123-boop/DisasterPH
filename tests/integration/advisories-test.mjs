// Advisory records (supabase/007_advisories.sql, src/lib/advisories/*): the
// SQL function against the real migration (PGlite), and end to end through
// refresh runs and the tsunami cron route.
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

globalThis.__db = await freshDb({ migrations: ["005_incidents_snapshot.sql", "007_advisories.sql", "008_advisories_end_when_lifted.sql"] });
const db = globalThis.__db;
const R = await mod("lib/advisories/records.ts");
const { rainIncidents } = await mod("lib/ingest/pagasa-rain.ts");

const URL_SL = "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd";
const ISSUED = new Date().toISOString();
const warning = (hazard) => ({
  kind: "warning", number: 4, office: "SLPRSD", weatherSystem: "Shearline", issuedAt: ISSUED,
  levels: [{ level: "ORANGE", areas: "Quezon, Rizal and Laguna", hazard }], body: [], advice: "TAKE APPROPRIATE ACTIONS.",
});
const at = (rows, seenAt) => rows.map((r) => ({ ...r, seen_at: seenAt }));
const rainRows = (hazard, seenAt, regions) => {
  const incs = rainIncidents("slprsd", URL_SL, warning(hazard), Date.now());
  if (regions) incs[0].metadata.warning_regions = regions;
  return at(R.advisoryRecords(incs), seenAt);
};
const tcIncident = (bulletinNo) => ({
  id: "PAGASA:tc-ada", source: "PAGASA", external_id: "tc-ada", event_type: "typhoon", title: `Typhoon "Ada" — Wind Signal No. 2`,
  description: "", latitude: 13, longitude: 125, severity: "warning", region: "", started_at: ISSUED, updated_at: ISSUED,
  metadata: { tc_name: "ADA", tc_category: "Typhoon", bulletin_no: bulletinNo, headline: "TYPHOON ADA", center_text: "The center of the eye was located 300 km East of Catarman.", bulletin_url: "https://www.pagasa.dost.gov.ph/tropical-cyclone/severe-weather-bulletin" },
});
const record = (rows, endFeeds = [], presentKeys = []) =>
  asRole(db, "service_role", "select * from public.record_advisory_versions($1::jsonb, $2::jsonb, $3::jsonb)", [JSON.stringify(rows), JSON.stringify(endFeeds), JSON.stringify(presentKeys)]);
const counts = (res) => { const { busy, ...c } = res.rows[0]; assert.equal(busy, false); return c; };
const rowsOf = async (key) => (await db.query("select * from public.advisories where product_key = $1 order by first_seen_at, id", [key])).rows;
const KEY = "PAGASA:rain-slprsd-orange";
const t = (min) => new RealDate(RealDate.parse("2026-12-03T06:00:00Z") + min * 60_000).toISOString();

// 1. Server-only
{
  for (const role of ["anon", "authenticated"]) {
    assert.match((await asRole(db, role, "select * from public.advisories")).error ?? "", /permission denied/);
    assert.match((await asRole(db, role, "select * from public.record_advisory_versions('[]'::jsonb, '[]'::jsonb, '[]'::jsonb)")).error ?? "", /permission denied/);
  }
  ok("anon and authenticated can neither read advisories nor record them");
}

// 2. Unchanged version: only last_seen_at moves
const V1 = "FLOODING is threatening in low lying areas.";
{
  assert.deepEqual(counts(await record(rainRows(V1, t(0)))), { inserted: 1, seen: 0, stale: 0, skipped: 0, ended: 0 });
  const before = (await rowsOf(KEY))[0];
  assert.deepEqual(counts(await record(rainRows(V1, t(3)))), { inserted: 0, seen: 1, stale: 0, skipped: 0, ended: 0 });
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
  assert.equal(counts(await record(rainRows(V2, t(6)))).inserted, 1);
  const [old, cur] = await rowsOf(KEY);
  assert.equal(old.superseded_at.toISOString(), t(6));
  assert.equal(old.supersede_reason, "source");
  assert.equal(cur.superseded_at, null);
  assert.notEqual(cur.source_hash, old.source_hash);
  assert.equal(cur.is_parser_change, false);
  assert.match(old.official_text, /FLOODING is threatening/, "the old version keeps its own text");
  ok("new agency content: a new row, the previous version superseded (reason: source) and kept as it was");
}

// 4. Parser change only: a new row flagged, same source_hash
{
  assert.equal(counts(await record(rainRows(V2, t(9), "CALABARZON|NCR"))).inserted, 1);
  const [prev, cur] = (await rowsOf(KEY)).slice(-2);
  assert.equal(cur.is_parser_change, true);
  assert.equal(cur.source_hash, prev.source_hash, "same agency content");
  assert.notEqual(cur.parsed_hash, prev.parsed_hash);
  assert.equal(prev.supersede_reason, "parser");
  ok("parser-only change: new row flagged is_parser_change with the same source_hash (AI keyed on source_hash runs nothing); old row unchanged");
}

// 5. Content that returns (A -> B -> A) is a new agency version, not a parser change
{
  assert.equal(counts(await record(rainRows(V1, t(10)))).inserted, 1);
  const cur = (await rowsOf(KEY)).at(-1);
  assert.equal(cur.is_parser_change, false);
  assert.equal((await rowsOf(KEY)).at(-2).supersede_reason, "source");
  ok("content that comes back after a change is recorded as a new version (reason: source), not as a parser change");
}

// 6. Older readings never win
{
  assert.deepEqual(counts(await record(rainRows("An older wording read before the latest one.", t(1)))), { inserted: 0, seen: 0, stale: 1, skipped: 0, ended: 0 });
  ok("a reading older than the current version (a slow run) is skipped, not recorded over it");
}

// 7. A row the database cannot store is skipped; the rest of the batch is recorded
{
  const [good] = rainRows(V1, t(11));
  const bad = { ...good, product_key: "PAGASA:bad", issued_at: "not a time" };
  const res = counts(await record([bad, good]));
  assert.equal(res.skipped, 1);
  assert.equal(res.seen, 1);
  ok("one bad row is skipped and counted; the other versions in the batch are still recorded");
}

// 8. Ending: only on a complete read, only when the page no longer shows the product (008)
{
  const tc = at(R.advisoryRecords([tcIncident(5)]), t(12));
  assert.equal(counts(await record(tc)).inserted, 1);
  const quake = at(R.advisoryRecords([{ id: "PHIVOLCS:q1", source: "PHIVOLCS", event_type: "earthquake", title: "M5.0", latitude: 12, longitude: 122, severity: "warning", region: "", started_at: t(0), updated_at: t(0), metadata: { magnitude: 5, eq_bulletin_loaded: true, bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/x/2026_1203_060000_B1.html" } }]), t(12));
  assert.equal(counts(await record(quake)).inserted, 1);
  // The rain warning is hidden by DisasterPH (e.g. older than 24 hours) but still on PAGASA's page: seen, not ended.
  assert.equal(counts(await record([], [{ feed: "PAGASA", seen_at: t(13) }, { feed: "PAGASA_RAIN", seen_at: t(13) }], ["PAGASA:tc-ada", KEY])).ended, 0, "still shown on the pages: not ended");
  assert.equal(counts(await record([], [])).ended, 0, "not read: nothing ended");
  const res = counts(await record([], [{ feed: "PAGASA", seen_at: t(15) }, { feed: "PAGASA_RAIN", seen_at: t(15) }, { feed: "PHIVOLCS", seen_at: t(15) }], []));
  assert.equal(res.ended, 2, "the cyclone bulletin and the rainfall warning");
  assert.equal((await rowsOf("PAGASA:tc-ada"))[0].ended_at.toISOString(), t(15));
  assert.equal((await rowsOf(KEY)).at(-1).ended_at.toISOString(), t(15));
  assert.equal((await rowsOf("PHIVOLCS:q1"))[0].ended_at, null, "earthquake bulletins are never ended");
  ok("ended only when a complete read no longer shows the product (a product DisasterPH merely hides stays current); not read ends nothing; earthquake bulletins never end");
}

// 9. Recorded rows never change, and only old versions can be deleted
{
  const id = (await rowsOf(KEY))[0].id;
  const current = (await rowsOf(KEY)).at(-1).id;
  const tries = [
    ["update public.advisories set official_text = 'edited' where id = $1", id, /cannot change/],
    ["update public.advisories set parsed = '{}'::jsonb where id = $1", id, /cannot change/],
    ["update public.advisories set last_seen_at = first_seen_at - interval '1 day' where id = $1", id, /cannot move back|check constraint/],
    ["update public.advisories set superseded_at = null, supersede_reason = null where id = $1", id, /set once/],
    ["delete from public.advisories where id = $1", current, /can be deleted/],
    ["delete from public.advisories where id = $1", id, /can be deleted/],
  ];
  for (const [sql, rowId, err] of tries) assert.match((await asRole(db, "service_role", sql, [rowId])).error ?? "", err, sql);
  ok("content is fixed once recorded; last_seen_at only moves forward; superseded_at is set once; current or recent versions cannot be deleted");
}

// 10. Retention: versions no longer current and unseen for 2 years go; current ones stay
{
  const [r] = rainRows("A very old wording.", t(0));
  await db.query(`insert into public.advisories (source, feed, product, product_key, title, official_text, parsed, parser_version, source_hash, parsed_hash, first_seen_at, last_seen_at, superseded_at, supersede_reason)
    values ('PAGASA','PAGASA_RAIN','rainfall_warning','PAGASA:old', 'old', 'old', '{}'::jsonb, 'x', $1, $1, now() - interval '3 years', now() - interval '3 years', now() - interval '3 years', 'source'),
           ('PAGASA','PAGASA_RAIN','rainfall_warning','PAGASA:old-current', 'old', 'old', '{}'::jsonb, 'x', $2, $2, now() - interval '3 years', now() - interval '3 years', null, null)`, [r.source_hash, r.parsed_hash]);
  for (let i = 0; i < 1500 && (await rowsOf("PAGASA:old")).length; i++) await record([]);
  assert.equal((await rowsOf("PAGASA:old")).length, 0, "superseded and unseen for 3 years: deleted");
  assert.equal((await rowsOf("PAGASA:old-current")).length, 1, "a current version is kept");
  ok("retention: versions no longer current and unseen for 2 years are deleted; current ones are kept");
}

// 11. End to end: refresh runs and the tsunami route
{
  await db.exec("alter table public.advisories disable trigger advisories_guard; delete from public.advisories; alter table public.advisories enable trigger advisories_guard;");
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-role-key-not-real";
  const SECRET = randomBytes(32).toString("base64url");
  process.env.CRON_SECRET = SECRET;
  globalThis.fetch = async () => { throw new Error("offline (fixture)"); }; // EONET etc.
  const S = await mod("lib/ingest/scheduler.ts");
  const store = await mod("lib/ingest/store.ts");
  S.earthquakeFetchers.phivolcs = async () => { throw new Error("offline (fixture)"); };
  S.earthquakeFetchers.usgs = async () => [];
  S.volcanoFetchers.phivolcs = async () => { throw new Error("offline (fixture)"); };
  let tc = { mode: "active" };
  S.pagasaFetchers.bulletin = async () => {
    if (tc.mode === "fail") throw new Error("PAGASA unreachable (fixture)");
    return tc.mode === "active"
      ? { events: [tcIncident(7)], note: "fixture", bulletin_state: "active" }
      : { events: [], note: "No active tropical cyclone (fixture)", bulletin_state: "none" };
  };
  let tsunamiEvents = [];
  S.tsunamiFetchers.page = async () => ({ infos: [], events: tsunamiEvents, note: "fixture", uncertain: false });
  let rain = { mode: "ok", hazard: V1 };
  S.pagasaRainFetchers.pages = async () => {
    if (rain.mode === "fail") throw new Error("PAGASA unreachable (fixture)");
    // "hidden": still on PAGASA's page but not displayed by DisasterPH (e.g. past its 24-hour window).
    const onPage = rain.mode !== "none";
    const events = onPage && rain.mode !== "hidden" ? rainIncidents("slprsd", URL_SL, warning(rain.hazard), Date.now()) : [];
    return { events, seenKeys: onPage ? [KEY] : [], failedParts: rain.mode === "partial" ? ["rain:nlprsd"] : [], note: "fixture", weatherAdvisoryState: "none", weatherAdvisory: null };
  };
  const warn = console.warn;
  const warnings = [];
  console.warn = (...a) => warnings.push(a.join(" "));
  const consoleLog = console.log;
  console.log = () => {};
  const run = async () => { later(70_000); S.resetScheduler(); return S.refreshDueSources(); };
  const snapshotAt = async () => (await db.query("select generated_at from public.incidents_snapshot where id = 1")).rows[0]?.generated_at?.getTime() ?? null;
  const current = async (key) => (await db.query("select official_text, ended_at, first_seen_at from public.advisories where product_key = $1 and superseded_at is null", [key])).rows;

  try {
    store.resetStore();
    let r = await run();
    assert.equal(r.saved, true, "snapshot saved");
    assert.equal((await current(KEY)).length, 1, "rain recorded on a complete read");
    assert.equal((await current("PAGASA:tc-ada")).length, 1, "cyclone bulletin recorded");
    const health = (await import(new URL(ROOT_URL + "/src/lib/ingest/store.ts").href)).getSourceHealth().find((h) => h.source === "PAGASA_RAIN");
    assert.equal((await current(KEY))[0].first_seen_at.toISOString(), new Date(health.last_success_at).toISOString(), "first seen = when PAGASA was read");

    rain = { mode: "partial", hazard: "A partial read must not record this." };
    tc = { mode: "fail" };
    r = await run();
    assert.equal(r.saved, true);
    assert.match((await current(KEY))[0].official_text, /FLOODING is threatening/, "partial read: nothing recorded");
    assert.equal((await current("PAGASA:tc-ada"))[0].ended_at, null, "PAGASA failed: the cyclone bulletin is not ended");

    tc = { mode: "none" };
    rain = { mode: "hidden" };
    await run();
    assert.ok((await current("PAGASA:tc-ada"))[0].ended_at, "complete read, no cyclone: ended");
    assert.equal((await current(KEY))[0].ended_at, null, "rainfall warning hidden by DisasterPH but still on PAGASA's page: not ended");

    rain = { mode: "none" };
    await run();
    assert.ok((await current(KEY))[0].ended_at, "PAGASA's page no longer has it: ended");
    ok("refresh: complete read records (first seen = time of the read); failed or partial read records and ends nothing; a product ends only when the agency page no longer shows it (not when DisasterPH merely hides it)");

    // Write failure: the snapshot is still saved.
    await db.exec("alter function public.record_advisory_versions(jsonb, jsonb, jsonb) rename to record_advisory_versions_off");
    rain = { mode: "ok", hazard: "Written while the recorder is broken." };
    const savedBefore = await snapshotAt();
    r = await run();
    assert.equal(r.saved, true);
    assert.ok((await snapshotAt()) > savedBefore, "snapshot newer");
    assert.ok(warnings.some((w) => /\[advisories\] not recorded/.test(w)), "the failure is logged");
    await db.exec("alter function public.record_advisory_versions_off(jsonb, jsonb, jsonb) rename to record_advisory_versions");
    ok("advisory write fails: the snapshot is still saved, the failure is logged");

    // Tsunami: recorded by the every-minute route.
    const route = await mod("app/api/cron/tsunami/route.ts");
    later(30_000);
    tsunamiEvents = [{ id: "PHIVOLCS:tsunami-20261203T0600", source: "PHIVOLCS", external_id: "tsunami-20261203T0600", event_type: "tsunami", title: "Tsunami Advisory · Eastern Samar", description: "", latitude: 11.5, longitude: 125.5, severity: "warning", region: "", started_at: ISSUED, updated_at: ISSUED,
      metadata: { tsunami_no: 1, tsunami_heading: "TSUNAMI ADVISORY", tsunami_issued_at: ISSUED, tsunami_areas: "Eastern Samar", evaluation: "Minor sea-level disturbance is expected.", action: "Stay away from the beach.", bulletin_url: "https://tsunami.phivolcs.dost.gov.ph/tsunami_bulletins/1.html" } }];
    const res = await route.GET(new Request("http://localhost/api/cron/tsunami", { headers: { authorization: `Bearer ${SECRET}` } }));
    assert.equal(res.status, 200);
    const tsu = (await db.query("select version_key, issued_at, source_url, official_text from public.advisories where product = 'tsunami_info'")).rows;
    assert.equal(tsu.length, 1);
    assert.equal(tsu[0].version_key, "No. 1");
    assert.equal(tsu[0].issued_at.toISOString(), ISSUED);
    assert.match(tsu[0].official_text, /evaluation: Minor sea-level disturbance/);
    ok("tsunami route (every minute): a tsunami bulletin is recorded on its own check, with PHIVOLCS's issue time and evaluation");
  } finally {
    console.warn = warn;
    console.log = consoleLog;
  }
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
