// Closed-tab tsunami push: alert building, cron auth, sent-once claims (memory and
// PGlite with 004_push_sent.sql), and the cron route end to end with mocked delivery.
// Run: npm run test:integration -- tsunami-push-test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { freshDb, asRole } from "./db.mjs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => { log.push("PASS " + m); };

globalThis.__db = await freshDb({ migrations: ["002_push_subscriptions.sql", "004_push_sent.sql"] });

const { tsunamiPushAlerts, tsunamiPushKey, TSUNAMI_PUSH_MAX_AGE_MS } = await mod("lib/tsunami-push.ts");
const { authorizeCron } = await mod("lib/push-dispatch-auth.ts");
const sent = await mod("lib/push-sent-store.ts");
const store = await mod("lib/push-subscription-store.ts");
const scheduler = await mod("lib/ingest/scheduler.ts");
const route = await mod("app/api/cron/tsunami/route.ts");
const { alertUrl } = await mod("lib/alert-url.ts");

const fx = JSON.parse(readFileSync(new URL("./fixtures/tsunami-incidents.json", import.meta.url), "utf8"));
const NOW = Date.now();
// Re-date the archived bulletins: issued 20 minutes ago.
const events = fx.events.map((e) => ({ ...e, updated_at: new Date(NOW - 20 * 60_000).toISOString() }));
const warning = events.find((e) => e.metadata.tsunami_kind === "warning");
const advisory = events.find((e) => e.metadata.tsunami_kind === "advisory");

// ── 1. Alerts from PHIVOLCS bulletins ──
{
  const alerts = tsunamiPushAlerts(events, NOW);
  assert.equal(alerts.length, 2);
  const w = alerts.find((a) => a.incidentId === warning.id);
  assert.equal(w.incidentTitle, `PHIVOLCS: ${warning.metadata.tsunami_heading}`);
  assert.equal(w.incidentSeverity, "critical");
  assert.equal(w.trigger, "new-critical");
  const action = warning.metadata.action.split("\n")[0].trim();
  assert.ok(w.message.startsWith(action.slice(0, 40)), w.message);
  assert.match(w.message, /Areas: /);
  assert.match(w.message, /Issued .* PHT\./);
  assert.ok(w.message.length <= 300);
  assert.equal(w.dedupeKey, tsunamiPushKey(warning));
  assert.ok(!w.dedupeKey.includes(":pdf"));
  const a = alerts.find((x) => x.incidentId === advisory.id);
  assert.equal(a.incidentSeverity, "warning");
  assert.match(a.message, /^PHIVOLCS has issued Tsunami Information No\. 2 as a PDF\. Open it for the latest\./);
  assert.ok(a.dedupeKey.endsWith(":no1:pdf2"), a.dedupeKey);
  ok("warning and advisory become pushes in PHIVOLCS's words (heading, action, areas, time); a newer PDF bulletin says so and has its own key");
}
{
  const old = events.map((e) => ({ ...e, updated_at: new Date(NOW - TSUNAMI_PUSH_MAX_AGE_MS - 60_000).toISOString() }));
  assert.equal(tsunamiPushAlerts(old, NOW).length, 0);
  const other = [{ ...warning, metadata: { ...warning.metadata, tsunami_kind: "other" } }, { ...warning, event_type: "earthquake" }];
  assert.equal(tsunamiPushAlerts(other, NOW).length, 0);
  ok("not pushed: bulletins older than 3 hours, other headings, non-tsunami events");
}
assert.equal(alertUrl("PHIVOLCS:tsunami-20260607T2337"), "/pulse/PHIVOLCS%3Atsunami-20260607T2337");
ok("notifications open the event's own page");

// ── 2. Cron authorization ──
{
  const S = "s".repeat(40);
  assert.equal(authorizeCron("Bearer x", undefined).status, 503);
  assert.equal(authorizeCron(`Bearer ${"a".repeat(10)}`, "a".repeat(10)).status, 503);
  assert.equal(authorizeCron(null, S).status, 401);
  assert.equal(authorizeCron(`Bearer ${S}x`, S).status, 401);
  assert.equal(authorizeCron(S, S).status, 401);
  assert.equal(authorizeCron(`Bearer ${S}`, S).ok, true);
  assert.equal(authorizeCron(`Bearer ${S}`, S).ok, true);
  ok("cron route: 503 when CRON_SECRET unset or short, 401 when wrong or missing, ok only with the exact Bearer secret");
}

// ── 3. Sent-once claims ──
async function claims(label) {
  const k = `test:${label}:${randomBytes(4).toString("hex")}`;
  assert.equal(await sent.claimPushKey(k), true);
  assert.equal(await sent.claimPushKey(k), false);
  await sent.releasePushKey(k);
  assert.equal(await sent.claimPushKey(k), true);
  const race = await Promise.all([1, 2, 3, 4].map(() => sent.claimPushKey(k + ":race")));
  assert.equal(race.filter(Boolean).length, 1);
  ok(`[${label}] a key is claimed once (also under concurrent claims); released keys can be claimed again`);
}
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
await claims("memory");
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-not-a-key";
await claims("supabase/PGlite");
{
  const r1 = await asRole(globalThis.__db, "anon", "select key from push_sent");
  assert.ok(r1.error || r1.rows.length === 0);
  const r2 = await asRole(globalThis.__db, "anon", "insert into push_sent (key) values ('x')");
  assert.ok(r2.error);
  ok("[004] anon cannot read or insert push_sent (RLS with no policies)");
}

// ── 4. The cron route end to end (PGlite, mocked delivery) ──
const SECRET = randomBytes(32).toString("base64url");
process.env.CRON_SECRET = SECRET;
const b64 = (buf) => buf.toString("base64url");
const sub = (host = "fcm.googleapis.com") => ({
  endpoint: `https://${host}/fcm/send/fixture-${b64(randomBytes(6))}`,
  expirationTime: null,
  keys: { p256dh: b64(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64(randomBytes(16)) },
});
const prefs = (over = {}) => ({ enabled: true, webPushEnabled: true, minSeverity: "warning", regions: [], escalations: true, newPlaceImpacts: true, ...over });
const everyone = sub();
const criticalOnly = sub("updates.push.services.mozilla.com");
const off = sub("web.push.apple.com");
const legacyNcr = sub();
const legacyDavao = sub();
await store.insertPushSubscription(everyone, prefs());
await store.insertPushSubscription(criticalOnly, prefs({ minSeverity: "critical" }));
await store.insertPushSubscription(off, prefs({ webPushEnabled: false }));
await store.insertPushSubscription(legacyNcr, prefs({ regions: ["National Capital Region (NCR)"] }));
await store.insertPushSubscription(legacyDavao, prefs({ regions: ["Davao Region"] })); // 2nd region named, not the first

let phivolcsCalls = 0;
scheduler.tsunamiFetchers.page = async () => {
  phivolcsCalls += 1;
  return { infos: [], events, note: "fixture", uncertain: false };
};
const req = (auth) => new Request("http://localhost/api/cron/tsunami", { headers: auth ? { authorization: auth } : {} });
const call = async (auth) => { const r = await route.GET(req(auth)); return { status: r.status, cache: r.headers.get("cache-control"), json: await r.json() }; };

{
  const r = await call(null);
  assert.equal(r.status, 401);
  assert.equal(phivolcsCalls, 0);
  ok("route without the secret: 401, PHIVOLCS not fetched");
}
delete process.env.NEXT_PUBLIC_BACKGROUND_PUSH;
process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "fixture-public";
process.env.VAPID_PRIVATE_KEY = "fixture-private";
{
  const r = await call(`Bearer ${SECRET}`);
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.equal(r.json.push, "not_configured");
  assert.equal(r.json.inEffect, 2);
  assert.equal(r.json.wouldSend, 2);
  assert.equal(r.json.telegram, "not_configured");
  assert.equal(globalThis.__pushCalls.length, 0);
  ok("NEXT_PUBLIC_BACKGROUND_PUSH not 'on': the route checks PHIVOLCS but sends nothing");
}
process.env.NEXT_PUBLIC_BACKGROUND_PUSH = "on";
// Forced checks run at most once per 20 s: move the app clock on instead of waiting.
let skew = 0;
const realNow = Date.now;
Date.now = () => realNow() + skew;
const wait20 = () => { skew += 20_100; };
wait20();
{
  const r = await call(`Bearer ${SECRET}`);
  assert.equal(r.json.push, "on");
  assert.equal(r.json.pushed.length, 2);
  const w = r.json.pushed.find((p) => p.key === tsunamiPushKey(warning));
  const a = r.json.pushed.find((p) => p.key === tsunamiPushKey(advisory));
  assert.deepEqual([w.sent, w.skipped], [3, 2]); // everyone, critical-only, Davao; skipped: alerts off, NCR-only
  assert.deepEqual([a.sent, a.skipped], [2, 3]); // critical-only also skips the advisory
  const text = JSON.stringify(r.json);
  for (const s of [everyone, criticalOnly, off, legacyNcr, legacyDavao]) assert.ok(!text.includes(s.endpoint));
  const endpoints = globalThis.__pushCalls.map((c) => c.endpoint);
  assert.ok(!endpoints.includes(off.endpoint));
  ok("warning pushed to all with closed-tab alerts on; older region-limited records match any named region; advisory skips 'critical only'; alerts-off skipped; response has counts, never endpoints");
}
{
  const before = globalThis.__pushCalls.length;
  wait20();
  const r = await call(`Bearer ${SECRET}`);
  assert.equal(r.json.pushed.length, 0);
  assert.equal(globalThis.__pushCalls.length, before);
  ok("next minute: nothing is pushed twice (claims in push_sent)");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
