import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { freshDb, asRole } from "./db.mjs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);

globalThis.__db = await freshDb({ migrations: ["002_push_subscriptions.sql"] });
process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "fixture-public";
process.env.VAPID_PRIVATE_KEY = "fixture-private";

const route = await mod("app/api/push/subscriptions/route.ts");
const store = await mod("lib/push-subscription-store.ts");
const { dispatchPushAlert } = await mod("lib/push-sender.ts");
const { isAllowedPushEndpoint } = await mod("lib/push-destination.ts");

const log = [];
const ok = (m) => log.push("PASS " + m);
const b64 = (buf) => buf.toString("base64url");
let n = 0;
function fixtureSub(host = "fcm.googleapis.com", path = "/fcm/send/") {
  return {
    endpoint: `https://${host}${path}fixture-${++n}-${b64(randomBytes(6))}`,
    expirationTime: null,
    keys: { p256dh: b64(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64(randomBytes(16)) },
  };
}
const prefs = (over = {}) => ({ enabled: true, webPushEnabled: true, minSeverity: "warning", regions: ["NCR"], escalations: true, newPlaceImpacts: true, ...over });
let ip = 0;
function req(method, body, { rawBody, fixedIp } = {}) {
  return new NextRequest("http://localhost:3000/api/push/subscriptions", {
    method,
    headers: { host: "localhost:3000", "content-type": "application/json", "x-forwarded-for": fixedIp ?? `10.1.${Math.floor(++ip / 250)}.${ip % 250}` },
    body: rawBody ?? JSON.stringify(body),
  });
}
async function call(p) { const r = await p; let j = null; try { j = await r.json(); } catch {} return { status: r.status, json: j }; }
const post = (sub, p = prefs()) => call(route.POST(req("POST", { subscription: sub, preferences: p })));
const del = (body) => call(route.DELETE(req("DELETE", body)));
const OWN_KEYS = ["endpoint", "minSeverity", "regions", "updatedAt", "webPushEnabled"];

// ── Destination allowlist (unit) ──
for (const good of [
  "https://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com/wp/abc",
  "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://web.push.apple.com/abc",
  "https://wns2-par02p.notify.windows.com/w/?token=abc", "https://fcm.googleapis.com:443/fcm/send/abc",
]) assert.ok(isAllowedPushEndpoint(good), good);
ok("allowlist accepts FCM, Mozilla, Apple, and WNS HTTPS endpoints");
for (const bad of [
  "http://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com.evil.example/x", "https://evilfcm.googleapis.com/x",
  "https://notify.windows.com/x", "https://evil.example/notify.windows.com", "https://user:pw@fcm.googleapis.com/x",
  "https://fcm.googleapis.com:8443/x", "https://169.254.169.254/latest/meta-data", "https://127.0.0.1/x", "https://localhost/x",
  "https://[::1]/x", "https://fcm.googleapis.com./x", "file:///etc/passwd", "javascript:alert(1)", "not a url",
  "https://fcm.googleapis.com/" + "a".repeat(2100),
]) assert.ok(!isAllowedPushEndpoint(bad), bad);
ok("allowlist rejects HTTP, lookalike/suffix hosts, userinfo, non-443 ports, IPs, localhost, metadata IP, trailing dot, other schemes, oversize URLs");

// ── Public listing removed ──
assert.equal(route.GET, undefined);
ok("GET handler removed (Next.js answers 405); no listing of endpoints or preferences");

async function suite(label) {
  // Create
  const a = fixtureSub();
  let r = await post(a);
  assert.equal(r.status, 201); assert.deepEqual(Object.keys(r.json.data).sort(), OWN_KEYS); assert.equal(r.json.data.endpoint, a.endpoint);
  assert.ok(!JSON.stringify(r.json).includes(a.keys.auth));
  ok(`[${label}] valid new subscription -> 201; response is the caller's own record, no keys echoed`);

  r = await post({ ...a, extra: "x", keys: { ...a.keys, extra: "y" } }, { ...prefs(), injected: true });
  const stored = await store.getPushSubscription(a.endpoint);
  assert.deepEqual(Object.keys(stored.subscription).sort(), ["endpoint", "expirationTime", "keys"]);
  assert.deepEqual(Object.keys(stored.subscription.keys).sort(), ["auth", "p256dh"]);
  assert.ok(!("injected" in stored.preferences));
  ok(`[${label}] unknown fields are stripped before storage`);

  // Validation
  const invalid = [
    ["http endpoint", { ...fixtureSub(), endpoint: "http://fcm.googleapis.com/fcm/send/x" }],
    ["metadata IP endpoint", { ...fixtureSub(), endpoint: "https://169.254.169.254/latest" }],
    ["lookalike host", { ...fixtureSub(), endpoint: "https://fcm.googleapis.com.evil.example/x" }],
    ["missing keys", { endpoint: fixtureSub().endpoint }],
    ["short auth", { ...fixtureSub(), keys: { ...fixtureSub().keys, auth: b64(randomBytes(8)) } }],
    ["bad p256dh", { ...fixtureSub(), keys: { ...fixtureSub().keys, p256dh: b64(randomBytes(65)).replace(/^./, "A") } }],
    ["non-numeric expirationTime", { ...fixtureSub(), expirationTime: "soon" }],
  ];
  for (const [name, sub] of invalid) {
    r = await post(sub);
    assert.equal(r.status, 400, name);
  }
  for (const [name, p] of [
    ["missing preferences", null], ["bad minSeverity", prefs({ minSeverity: "low" })],
    ["too many regions", prefs({ regions: Array.from({ length: 40 }, (_, i) => "R" + i) })], ["non-boolean flag", prefs({ enabled: "yes" })],
  ]) { r = await post(fixtureSub(), p); assert.equal(r.status, 400, name); }
  r = await call(route.POST(req("POST", null, { rawBody: "{nope" }))); assert.equal(r.status, 400);
  r = await call(route.POST(req("POST", null, { rawBody: JSON.stringify({ pad: "x".repeat(9000) }) }))); assert.equal(r.status, 413);
  ok(`[${label}] invalid endpoints, keys, preferences, malformed and oversized bodies -> 400/413`);

  // Ownership on update
  const attacker = { ...a, keys: { p256dh: fixtureSub().keys.p256dh, auth: b64(randomBytes(16)) } };
  r = await post(attacker, prefs({ minSeverity: "critical", regions: [] }));
  assert.equal(r.status, 403);
  const after = await store.getPushSubscription(a.endpoint);
  assert.equal(after.subscription.keys.auth, a.keys.auth); assert.deepEqual(after.preferences.regions, ["NCR"]);
  ok(`[${label}] overwrite of someone else's endpoint with different keys -> 403, record unchanged`);
  r = await post(a, prefs({ minSeverity: "critical" }));
  assert.equal(r.status, 200); assert.equal(r.json.data.minSeverity, "critical");
  ok(`[${label}] owner (matching keys.auth) can update preferences -> 200`);

  // Ownership on delete
  r = await del({ endpoint: a.endpoint });
  assert.equal(r.status, 400);
  ok(`[${label}] old client DELETE shape {endpoint} without proof -> 400`);
  r = await del({ subscription: { endpoint: a.endpoint, keys: { auth: b64(randomBytes(16)) } } });
  const wrong = r;
  assert.equal(r.status, 404); assert.ok(await store.getPushSubscription(a.endpoint));
  r = await del({ subscription: { endpoint: fixtureSub().endpoint, keys: { auth: b64(randomBytes(16)) } } });
  assert.equal(r.status, 404); assert.deepEqual(r.json, wrong.json);
  ok(`[${label}] DELETE with wrong secret -> 404 and record kept; unknown endpoint gives the identical response`);
  r = await del({ subscription: { endpoint: a.endpoint, keys: { auth: a.keys.auth } } });
  assert.equal(r.status, 200); assert.equal(await store.getPushSubscription(a.endpoint), null);
  ok(`[${label}] owner DELETE with endpoint + keys.auth -> 200, record removed (turn-off works)`);

  // Legacy records (written before validation existed)
  const legacy = fixtureSub();
  const legacyMoz = fixtureSub("updates.push.services.mozilla.com", "/wpush/v2/");
  const junk = { endpoint: "https://fcm.googleapis.com/fcm/send/legacy-junk-" + ++n };
  for (const s of [legacy, legacyMoz, junk]) await store.insertPushSubscription(s, prefs());
  r = await del({ subscription: { endpoint: legacy.endpoint, keys: { auth: legacy.keys.auth } } });
  assert.equal(r.status, 200);
  r = await del({ subscription: { endpoint: legacyMoz.endpoint, keys: { auth: legacyMoz.keys.auth + "==" } } });
  assert.equal(r.status, 200);
  ok(`[${label}] legacy subscriptions opt out with the browser's existing keys (no re-enrollment; padded base64 accepted)`);
  r = await del({ subscription: { endpoint: junk.endpoint, keys: { auth: b64(randomBytes(16)) } } });
  assert.equal(r.status, 404); assert.ok(await store.getPushSubscription(junk.endpoint));
  ok(`[${label}] legacy record with no auth secret cannot be claimed or deleted by anyone (left in place)`);
  r = await post({ ...fixtureSub(), endpoint: junk.endpoint });
  assert.equal(r.status, 403);
  ok(`[${label}] legacy record with no auth secret cannot be overwritten`);
  await store.deletePushSubscription(junk.endpoint);
}

// In-memory store (local dev / no Supabase env)
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
await suite("memory store");
// Supabase path (PGlite + service_role via stand-in client)
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://fixture.invalid"; process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-not-a-key";
await suite("supabase/PGlite");
const guarded = globalThis.__queries.filter((q) => /^(update|delete) from push_subscriptions|^update push_subscriptions/.test(q) && q.includes("subscription->'keys'->>'auth'"));
assert.ok(guarded.length >= 3);
ok("[supabase/PGlite] owner updates/deletes are pinned to the verified auth secret in the WHERE clause");

// Direct database access under 002 (anon key via Data API)
const anonRead = await asRole(globalThis.__db, "anon", "select endpoint from push_subscriptions");
assert.ok(anonRead.error || anonRead.rows.length === 0);
const anonWrite = await asRole(globalThis.__db, "anon", "insert into push_subscriptions (endpoint, subscription) values ('https://x', '{}')");
assert.ok(anonWrite.error);
ok("[002] anon cannot read or insert push_subscriptions directly (RLS with no policies)");

// Rate limit
let last;
for (let i = 0; i < 21; i++) last = await call(route.DELETE(req("DELETE", { subscription: {} }, { fixedIp: "10.200.0.1" })));
assert.equal(last.status, 429);
ok("per-IP rate limit on subscription writes -> 429");

// ── Send-time destination check on previously stored records (mocked delivery) ──
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
for (const r of await store.listPushSubscriptions()) await store.deletePushSubscription(r.endpoint);
const allowed = [fixtureSub(), fixtureSub("updates.push.services.mozilla.com", "/wpush/v2/"), fixtureSub("web.push.apple.com", "/"), fixtureSub("wns2-par02p.notify.windows.com", "/w/?token=")];
const stale = [
  { ...fixtureSub(), endpoint: "http://localhost:8080/internal" },
  { ...fixtureSub(), endpoint: "https://169.254.169.254/latest/meta-data" },
  { ...fixtureSub(), endpoint: "https://fcm.googleapis.com.evil.example/x" },
];
for (const s of [...allowed, ...stale]) await store.insertPushSubscription(s, prefs({ regions: [] }));
// Record whose stored subscription.endpoint differs from its key (tampered legacy row)
const decoy = fixtureSub();
const tampered = { ...fixtureSub(), endpoint: "https://10.0.0.5/admin" };
globalThis.disasterphPushSubscriptions.set(decoy.endpoint, { endpoint: decoy.endpoint, subscription: tampered, preferences: prefs({ regions: [] }), createdAt: "", updatedAt: "" });
const alert = { id: "a", dedupeKey: "k", incidentId: "i", incidentTitle: "FIXTURE", incidentSeverity: "critical", incidentRegion: "NCR", trigger: "new-critical", message: "fixture" };
const res = await dispatchPushAlert(alert);
const sentTo = globalThis.__pushCalls.map((c) => c.endpoint).sort();
assert.deepEqual(sentTo, allowed.map((s) => s.endpoint).sort());
assert.equal(res.sent, 4); assert.equal(res.blocked, 4);
assert.ok(globalThis.__pushCalls.every((c) => c.options?.timeout === 10000));
assert.equal((await store.listPushSubscriptions()).length, 8);
ok("dispatch sends only to allowlisted providers; 4 stale/tampered records blocked at send time, not deleted; 10s timeout set");

// ── Background delivery still disabled ──
const notif = await mod("lib/notifications.ts");
assert.equal(notif.BACKGROUND_PUSH_AVAILABLE, false);
ok("BACKGROUND_PUSH_AVAILABLE is still false");

// ── Browser opt-out helper (legacy subscription in the browser) ──
async function runUnsubscribe(fetchImpl) {
  const sub = fixtureSub();
  let unsubscribed = false; const bodies = [];
  globalThis.window = globalThis; globalThis.Notification = function () {}; globalThis.PushManager = function () {};
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { serviceWorker: { ready: Promise.resolve({ pushManager: { getSubscription: async () => ({ endpoint: sub.endpoint, toJSON: () => sub, unsubscribe: async () => { unsubscribed = true; return true; } }) } }) } } });
  globalThis.fetch = async (url, init) => { bodies.push(JSON.parse(init.body)); return fetchImpl(); };
  await notif.unsubscribeFromPush();
  return { unsubscribed, body: bodies[0], sub };
}
let u = await runUnsubscribe(async () => new Response("{}", { status: 200 }));
assert.ok(u.unsubscribed); assert.deepEqual(u.body, { subscription: { endpoint: u.sub.endpoint, keys: { auth: u.sub.keys.auth } } });
ok("unsubscribeFromPush sends only endpoint + keys.auth and unsubscribes the browser");
u = await runUnsubscribe(async () => new Response("{}", { status: 404 }));
assert.ok(u.unsubscribed);
u = await runUnsubscribe(async () => { throw new TypeError("offline"); });
assert.ok(u.unsubscribed);
ok("turning alerts off still unsubscribes the browser when the server returns 404 or the network fails");

console.log(log.join("\n"));
console.log(`PUSH TESTS: ${log.length} passed`);
