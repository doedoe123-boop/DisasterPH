import assert from "node:assert/strict";
import { freshDb } from "./db.mjs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
globalThis.__db = await freshDb({ migrations: ["001_community_reports.sql", "003_lock_down_community_reports.sql"] });
const TOKEN = "fixture-moderator-token-" + "x".repeat(24); // disposable, test-only
process.env.ADMIN_TOKEN = TOKEN;
const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);
const reports = await mod("app/api/reports/route.ts");
const byId = await mod("app/api/reports/[id]/route.ts");
const queue = await mod("app/api/reports/moderation/route.ts");
const session = await mod("app/api/moderator/session/route.ts");
const { createModeratorSession, MODERATOR_COOKIE } = await mod("lib/moderator-auth.ts");

const H = "localhost:3000";
let ipN = 0;
function req(path, { method = "GET", body, headers = {}, cookie } = {}) {
  const h = { host: H, "x-forwarded-for": `10.0.0.${++ipN}`, ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = `${MODERATOR_COOKIE}=${cookie}`;
  return new NextRequest(`http://${H}${path}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}
const ctx = (id) => ({ params: Promise.resolve({ id }) });
async function call(p) {
  const r = await p;
  let j = null;
  try { j = await r.clone().json(); } catch { /* no body */ }
  return { status: r.status, json: j, res: r };
}
const dbRows = async () =>
  (await globalThis.__db.query("select id, title, status, moderated_by from community_reports order by created_at")).rows;
const log = [];
const ok = (m) => log.push("PASS " + m);
const PUBLIC_KEYS = ["category", "created_at", "description", "id", "latitude", "location_label", "longitude", "status", "title", "updated_at"];
const submission = (title, extra = {}) => ({
  category: "flooding", title, description: "fixture", latitude: 14.6, longitude: 121.0,
  location_label: "Manila (fixture)", reporter_name: "Fixture Reporter", website: "", ...extra,
});

// ── Anonymous submission ──
let r = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("A", { status: "approved", moderated_by: "attacker", moderation_reason: "x" }) })));
assert.equal(r.status, 201);
assert.equal(r.json.data.status, "pending");
assert.deepEqual(Object.keys(r.json.data).sort(), PUBLIC_KEYS);
ok("anonymous POST /api/reports -> 201, stored pending even when body says approved; response has public fields only");
const idA = r.json.data.id;
r = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("B") })));
const idB = r.json.data.id;
r = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("C") })));
const idC = r.json.data.id;
assert.ok((await dbRows()).every((x) => x.status === "pending" && x.moderated_by === null));
ok("all submissions in DB are pending with no moderation fields");
r = await call(reports.POST(req("/api/reports", { method: "POST", body: "{not json" })));
assert.equal(r.status, 400); ok("malformed JSON submission -> 400");
r = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("bot", { website: "spam" }) })));
assert.equal(r.status, 201); assert.equal((await dbRows()).length, 3); ok("honeypot still silently drops bot submissions");
r = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("far", { latitude: 40, longitude: -70 }) })));
assert.equal(r.status, 400); ok("geofence validation still enforced");
{
  let last;
  for (let i = 0; i < 6; i++) {
    last = await call(reports.POST(req("/api/reports", { method: "POST", body: submission("rl" + i, { latitude: 999 }), headers: { "x-forwarded-for": "10.9.9.9" } })));
  }
  assert.equal(last.status, 429); ok("per-IP submission rate limit still enforced");
}

// ── Public list ──
r = await call(reports.GET());
assert.equal(r.status, 200); assert.equal(r.json.data.length, 0); ok("public GET /api/reports hides pending reports");

// ── Anonymous moderation attempts ──
const before = JSON.stringify(await dbRows());
const attempts = [
  ["PATCH without session", () => byId.PATCH(req(`/api/reports/${idA}`, { method: "PATCH", body: { status: "approved" } }), ctx(idA))],
  ["PATCH with old x-admin-token header (correct value)", () => byId.PATCH(req(`/api/reports/${idA}`, { method: "PATCH", body: { status: "approved" }, headers: { "x-admin-token": TOKEN } }), ctx(idA))],
  ["PATCH with forged session cookie", () => byId.PATCH(req(`/api/reports/${idA}`, { method: "PATCH", body: { status: "approved" }, cookie: "9999999999." + "A".repeat(43) }), ctx(idA))],
  ["PATCH with expired session", () => byId.PATCH(req(`/api/reports/${idA}`, { method: "PATCH", body: { status: "approved" }, cookie: createModeratorSession(Date.now() - 9 * 3600e3) }), ctx(idA))],
  ["DELETE without session", () => byId.DELETE(req(`/api/reports/${idA}`, { method: "DELETE" }), ctx(idA))],
  ["GET moderation queue without session", () => queue.GET(req("/api/reports/moderation"))],
];
for (const [name, fn] of attempts) {
  r = await call(fn());
  assert.equal(r.status, 401, name);
  ok(`anonymous ${name} -> 401`);
}
assert.equal(JSON.stringify(await dbRows()), before); ok("database unchanged after all anonymous moderation attempts");

// ── Moderator sign-in ──
r = await call(session.POST(req("/api/moderator/session", { method: "POST", body: { token: "wrong" } })));
assert.equal(r.status, 401); assert.equal(r.res.headers.get("set-cookie"), null); ok("sign-in with wrong token -> 401, no cookie");
r = await call(session.POST(req("/api/moderator/session", { method: "POST", body: { token: TOKEN }, headers: { origin: "https://evil.example" } })));
assert.equal(r.status, 403); ok("cross-origin sign-in -> 403");
r = await call(session.POST(req("/api/moderator/session", { method: "POST", body: { token: TOKEN }, headers: { origin: `http://${H}` } })));
assert.equal(r.status, 200);
const setCookie = r.res.headers.get("set-cookie");
assert.match(setCookie, /HttpOnly/i);
assert.match(setCookie, /SameSite=strict/i);
assert.match(setCookie, /Max-Age=28800/);
assert.ok(!setCookie.includes(TOKEN));
const cookie = setCookie.match(new RegExp(`${MODERATOR_COOKIE}=([^;]+)`))[1];
ok("sign-in with correct token -> 200, HttpOnly SameSite=Strict 8h cookie that does not contain the token");
r = await call(session.GET(req("/api/moderator/session", { cookie })));
assert.equal(r.json.moderator, true);
r = await call(session.GET(req("/api/moderator/session")));
assert.equal(r.json.moderator, false); ok("session status endpoint reflects cookie");

// ── Moderator work ──
r = await call(queue.GET(req("/api/reports/moderation", { cookie })));
assert.equal(r.status, 200); assert.equal(r.json.data.length, 3); assert.equal(r.json.data[0].reporter_name, "Fixture Reporter");
ok("moderator sees full queue incl. pending and reporter_name");
r = await call(byId.PATCH(req(`/api/reports/${idA}`, { method: "PATCH", cookie, body: { status: "approved", moderation_reason: "verified", moderated_by: "Spoofed Name" }, headers: { origin: `http://${H}` } }), ctx(idA)));
assert.equal(r.status, 200); assert.equal(r.json.data.status, "approved"); assert.equal(r.json.data.moderated_by, "Moderator");
ok("moderator approves -> 200; moderated_by set server-side (client value ignored)");
r = await call(byId.PATCH(req(`/api/reports/${idB}`, { method: "PATCH", cookie, body: { status: "rejected", moderation_reason: "duplicate" } }), ctx(idB)));
assert.equal(r.status, 200); assert.equal(r.json.data.status, "rejected"); ok("moderator rejects -> 200");
r = await call(byId.PATCH(req(`/api/reports/${idC}`, { method: "PATCH", cookie, body: { status: "approved" }, headers: { origin: "https://evil.example" } }), ctx(idC)));
assert.equal(r.status, 403); ok("cross-origin PATCH with a valid session -> 403");
r = await call(byId.PATCH(req(`/api/reports/${idC}`, { method: "PATCH", cookie, body: { status: "pending" } }), ctx(idC)));
assert.equal(r.status, 400); ok("invalid status -> 400");
r = await call(byId.PATCH(req("/api/reports/not-a-uuid", { method: "PATCH", cookie, body: { status: "approved" } }), ctx("not-a-uuid")));
assert.equal(r.status, 400); ok("invalid id -> 400");
const missing = "00000000-0000-4000-8000-000000000000";
r = await call(byId.PATCH(req(`/api/reports/${missing}`, { method: "PATCH", cookie, body: { status: "approved" } }), ctx(missing)));
assert.equal(r.status, 404); ok("unknown report -> 404");
r = await call(byId.DELETE(req(`/api/reports/${idC}`, { method: "DELETE", cookie }), ctx(idC)));
assert.equal(r.status, 200); assert.equal((await dbRows()).length, 2); ok("moderator deletes -> 200, row removed");

// ── Public list after moderation ──
r = await call(reports.GET());
assert.equal(r.json.data.length, 1); assert.equal(r.json.data[0].id, idA);
assert.deepEqual(Object.keys(r.json.data[0]).sort(), PUBLIC_KEYS);
ok("public list returns only the approved report with public fields only; rejected hidden");

// ── Rotation / misconfiguration ──
process.env.ADMIN_TOKEN = "rotated-fixture-token-" + "y".repeat(24);
r = await call(queue.GET(req("/api/reports/moderation", { cookie })));
assert.equal(r.status, 401); ok("rotating ADMIN_TOKEN invalidates existing moderator sessions");
process.env.ADMIN_TOKEN = "short";
r = await call(session.POST(req("/api/moderator/session", { method: "POST", body: { token: "short" } })));
assert.equal(r.status, 503); ok("ADMIN_TOKEN shorter than 32 chars -> moderation disabled (503)");
delete process.env.ADMIN_TOKEN;
r = await call(byId.DELETE(req(`/api/reports/${idA}`, { method: "DELETE", cookie }), ctx(idA)));
assert.equal(r.status, 503); ok("ADMIN_TOKEN unset -> moderation routes fail closed (503)");

assert.ok(globalThis.__queries.every((q) => !/select \*/.test(q)));
ok("no route issued select *");
console.log(log.join("\n"));
console.log(`ROUTE TESTS: ${log.length} passed`);
