// Atomic ownership enforcement under races, and "rejected writes leave the
// stored record unchanged". Supabase path runs on PGlite (002) via the
// stand-in client; memory path uses the in-process store.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { freshDb } from "./db.mjs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);
globalThis.__db = await freshDb({ migrations: ["002_push_subscriptions.sql"] });
const route = await mod("app/api/push/subscriptions/route.ts");
const store = await mod("lib/push-subscription-store.ts");

const log = [];
const ok = (m) => log.push("PASS " + m);
const b64 = (b) => b.toString("base64url");
let n = 0;
const sub = () => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/race-${++n}-${b64(randomBytes(6))}`,
  expirationTime: null,
  keys: { p256dh: b64(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64(randomBytes(16)) },
});
const prefs = (o = {}) => ({ enabled: true, webPushEnabled: true, minSeverity: "warning", regions: ["NCR"], escalations: true, newPlaceImpacts: true, ...o });
let ip = 0;
const req = (method, body) => new NextRequest("http://localhost:3000/api/push/subscriptions", {
  method, headers: { host: "localhost:3000", "content-type": "application/json", "x-forwarded-for": `10.7.${Math.floor(++ip / 250)}.${ip % 250}` }, body: JSON.stringify(body),
});
const call = async (p) => { const r = await p; return { status: r.status, json: await r.json() }; };
const post = (s, p = prefs()) => call(route.POST(req("POST", { subscription: s, preferences: p })));
const del = (endpoint, auth) => call(route.DELETE(req("DELETE", { subscription: { endpoint, keys: { auth } } })));
const snapshot = async (endpoint) => JSON.stringify(await store.getPushSubscription(endpoint));
const rawRow = async (endpoint) => (await globalThis.__db.query("select * from push_subscriptions where endpoint = $1", [endpoint])).rows[0];

async function suite(label, supabase) {
  // ── Deterministic lost-create race (Supabase path: inject competing insert) ──
  if (supabase) {
    const owner = sub();
    let fired = false;
    globalThis.__beforeQuery = async (q) => {
      if (!fired && q.startsWith("insert into push_subscriptions")) {
        fired = true; // competing request from the SAME owner wins the insert
        await globalThis.__db.query("insert into push_subscriptions (endpoint, subscription, preferences) values ($1, $2, $3)", [owner.endpoint, JSON.stringify(owner), JSON.stringify(prefs())]);
      }
    };
    let r = await post(owner, prefs({ minSeverity: "critical" }));
    globalThis.__beforeQuery = null;
    assert.ok(fired); assert.equal(r.status, 200); assert.equal(r.json.data.minSeverity, "critical");
    ok(`[${label}] owner loses the insert race (unique violation) -> re-read, ownership re-checked, update 200 (was 403 in dc2becb)`);

    const victim = sub(); const attacker = { ...sub(), endpoint: victim.endpoint };
    fired = false;
    globalThis.__beforeQuery = async (q) => {
      if (!fired && q.startsWith("insert into push_subscriptions")) {
        fired = true;
        await globalThis.__db.query("insert into push_subscriptions (endpoint, subscription, preferences) values ($1, $2, $3)", [victim.endpoint, JSON.stringify(victim), JSON.stringify(prefs())]);
      }
    };
    const before = JSON.stringify(await rawRow(victim.endpoint) ?? null);
    r = await post(attacker, prefs({ regions: [] }));
    globalThis.__beforeQuery = null;
    assert.equal(r.status, 403);
    const row = await rawRow(victim.endpoint);
    assert.equal(row.subscription.keys.auth, victim.keys.auth); assert.deepEqual(row.preferences.regions, ["NCR"]);
    assert.equal(before, "null");
    ok(`[${label}] different keys lose the insert race -> 403, winner's row (keys, preferences) unchanged`);

    // Row's secret changes between ownership check and pinned UPDATE -> pinned update matches 0 rows
    const o2 = sub(); await post(o2);
    fired = false;
    globalThis.__beforeQuery = async (q) => {
      if (!fired && q.startsWith("update push_subscriptions")) {
        fired = true;
        await globalThis.__db.query("update push_subscriptions set subscription = jsonb_set(subscription, '{keys,auth}', to_jsonb($2::text)) where endpoint = $1", [o2.endpoint, b64(randomBytes(16))]);
      }
    };
    r = await post(o2, prefs({ minSeverity: "critical" }));
    globalThis.__beforeQuery = null;
    assert.equal(r.status, 403);
    assert.equal((await rawRow(o2.endpoint)).preferences.minSeverity, "warning");
    ok(`[${label}] secret replaced between check and UPDATE -> pinned UPDATE affects 0 rows, re-check -> 403, preferences unchanged`);

    // Row deleted between ownership check and UPDATE -> loop re-creates for the presenter
    const o3 = sub(); await post(o3);
    fired = false;
    globalThis.__beforeQuery = async (q) => {
      if (!fired && q.startsWith("update push_subscriptions")) { fired = true; await globalThis.__db.query("delete from push_subscriptions where endpoint = $1", [o3.endpoint]); }
    };
    r = await post(o3, prefs({ minSeverity: "critical" }));
    globalThis.__beforeQuery = null;
    assert.equal(r.status, 201);
    ok(`[${label}] row deleted between check and UPDATE -> retried as a create (201), not a false 403`);

    // Pinned DELETE: secret replaced between check and DELETE -> 0 rows -> 404, row kept
    const o4 = sub(); await post(o4);
    fired = false;
    const newAuth = b64(randomBytes(16));
    globalThis.__beforeQuery = async (q) => {
      if (!fired && q.startsWith("delete from push_subscriptions")) {
        fired = true;
        await globalThis.__db.query("update push_subscriptions set subscription = jsonb_set(subscription, '{keys,auth}', to_jsonb($2::text)) where endpoint = $1", [o4.endpoint, newAuth]);
      }
    };
    r = await del(o4.endpoint, o4.keys.auth);
    globalThis.__beforeQuery = null;
    assert.equal(r.status, 404); assert.equal((await rawRow(o4.endpoint)).subscription.keys.auth, newAuth);
    ok(`[${label}] secret replaced between check and DELETE -> pinned DELETE affects 0 rows -> 404, row kept`);
  }

  // ── Real concurrency: 10 parallel creates for one endpoint ──
  const same = sub();
  let results = await Promise.all(Array.from({ length: 10 }, () => post(same)));
  let codes = results.map((r) => r.status).sort();
  assert.equal(codes.filter((c) => c === 201).length, 1, codes.join());
  assert.ok(codes.every((c) => c === 201 || c === 200), codes.join());
  ok(`[${label}] 10 concurrent creates by the same owner -> exactly one 201, the rest 200 (codes: ${codes.join(",")})`);

  const target = sub();
  const contenders = Array.from({ length: 10 }, () => ({ ...sub(), endpoint: target.endpoint }));
  results = await Promise.all(contenders.map((c) => post(c)));
  const winners = results.map((r, i) => [r.status, i]).filter(([s]) => s === 201);
  assert.equal(winners.length, 1); assert.ok(results.every((r) => r.status === 201 || r.status === 403));
  const storedAuth = (await store.getPushSubscription(target.endpoint)).subscription.keys.auth;
  assert.equal(storedAuth, contenders[winners[0][1]].keys.auth);
  ok(`[${label}] 10 concurrent creates with different keys -> one 201, nine 403, stored secret is the winner's`);

  // ── Rejected writes leave the stored record byte-for-byte unchanged ──
  const owned = sub();
  await post(owned);
  const before = await snapshot(owned.endpoint);
  const attempts = [
    ["POST with different keys", () => post({ ...sub(), endpoint: owned.endpoint }, prefs({ regions: [], minSeverity: "critical", webPushEnabled: false }))],
    ["POST with same p256dh but wrong auth", () => post({ ...owned, keys: { ...owned.keys, auth: b64(randomBytes(16)) } })],
    ["POST invalid payload for same endpoint", () => post({ ...owned, keys: { ...owned.keys, auth: "short" } })],
    ["DELETE with wrong secret", () => del(owned.endpoint, b64(randomBytes(16)))],
    ["DELETE without proof", () => call(route.DELETE(req("DELETE", { endpoint: owned.endpoint })))],
  ];
  for (const [name, fn] of attempts) {
    const r = await fn();
    assert.ok([400, 403, 404].includes(r.status), name);
    assert.equal(await snapshot(owned.endpoint), before, name);
  }
  ok(`[${label}] 5 rejected writes (403/404/400) leave subscription, preferences, and updatedAt unchanged`);

  // Owner update + owner delete still work, padded secret canonicalized
  let r = await post({ ...owned, keys: { ...owned.keys, auth: owned.keys.auth + "==" } }, prefs({ minSeverity: "critical" }));
  assert.equal(r.status, 200);
  assert.equal((await store.getPushSubscription(owned.endpoint)).subscription.keys.auth, owned.keys.auth);
  ok(`[${label}] owner update with padded base64 secret -> 200, stored secret stays canonical (unpadded)`);
  r = await del(owned.endpoint, owned.keys.auth);
  assert.equal(r.status, 200); assert.equal(await store.getPushSubscription(owned.endpoint), null);
  ok(`[${label}] owner delete -> 200, record removed`);

  // Status code reconciliation
  const fresh = sub();
  assert.equal((await post(fresh)).status, 201);
  assert.equal((await post({ ...sub(), endpoint: fresh.endpoint })).status, 403);
  const unknown = await del(sub().endpoint, b64(randomBytes(16)));
  const wrong = await del(fresh.endpoint, b64(randomBytes(16)));
  assert.equal(unknown.status, 404); assert.deepEqual(unknown.json, wrong.json);
  ok(`[${label}] codes: create 201, owner update 200, POST non-owner 403, DELETE wrong/unknown identical 404, invalid 400`);
}

delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
await suite("memory store", false);
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-not-a-key";
await suite("supabase/PGlite", true);

console.log(log.join("\n"));
console.log(`RACE TESTS: ${log.length} passed`);
