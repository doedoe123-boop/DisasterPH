// Staff sign-in, roles and audit log (supabase/009_staff.sql, src/lib/staff/*,
// /api/staff/session), against the real migrations in PGlite.
// Run: npm run test:integration -- staff
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { asRole, freshDb } from "./db.mjs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

globalThis.__db = await freshDb({ migrations: ["001_community_reports.sql", "003_lock_down_community_reports.sql", "009_staff.sql"] });
const db = globalThis.__db;
const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);

// People: a reviewer, a moderator, an admin, an inactive reviewer, and a non-staff user.
const ids = { reviewer: randomUUID(), moderator: randomUUID(), admin: randomUUID(), inactive: randomUUID(), outsider: randomUUID() };
for (const [name, id] of Object.entries(ids)) await db.query("insert into auth.users (id, email) values ($1, $2)", [id, `${name}@fixture.invalid`]);
await db.query(`insert into public.staff_members (user_id, display_name, role, active, deactivated_at) values
  ($1, 'Rita Reviewer', 'reviewer', true, null), ($2, 'Mo Moderator', 'moderator', true, null),
  ($3, 'Ada Admin', 'admin', true, null), ($4, 'Ina Inactive', 'reviewer', false, now())`, [ids.reviewer, ids.moderator, ids.admin, ids.inactive]);
const token = (who, aal = "aal1") => {
  const jwt = `fixture-${who}-${aal}-${randomBytes(8).toString("hex")}`;
  globalThis.__claims[jwt] = { sub: ids[who], aud: "authenticated", aal };
  return jwt;
};

// 1. Tables are server-only; the audit log is append-only
{
  for (const role of ["anon", "authenticated"]) {
    for (const table of ["staff_members", "audit_log"]) {
      assert.match((await asRole(db, role, `select * from public.${table}`)).error ?? "", /permission denied/, `${role} ${table}`);
    }
  }
  await db.query("insert into public.audit_log (action) values ('staff.signed_in')");
  for (const sql of ["update public.audit_log set action = 'staff.signed_out'", "delete from public.audit_log", "truncate public.audit_log"]) {
    assert.match((await asRole(db, "service_role", sql)).error ?? "", /append-only|permission denied/, sql);
  }
  assert.match((await db.query("truncate public.audit_log").catch((e) => ({ error: e.message }))).error ?? "", /append-only/, "not even the table owner can truncate");
  const col = (await db.query("select 1 from information_schema.columns where table_name = 'community_reports' and column_name = 'moderated_by_user'")).rows;
  assert.equal(col.length, 1);
  ok("staff_members and audit_log are server-only; audit_log cannot be updated, deleted or truncated; community_reports.moderated_by_user added");
}

const H = "localhost:3000";
let ipN = 0;
const req = (method, { body, cookie, headers = {} } = {}) =>
  new NextRequest(`http://${H}/api/staff/session`, {
    method,
    headers: { host: H, "x-forwarded-for": `10.1.0.${++ipN}`, ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie: `disasterph_staff=${cookie}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
const call = async (p) => {
  const res = await p;
  return { status: res.status, json: await res.clone().json().catch(() => null), cookie: res.cookies.get("disasterph_staff")?.value ?? null, res };
};
const audits = async (action) => (await db.query("select * from public.audit_log where action = $1 order by id", [action])).rows;

// Not configured: refused, nothing set.
const route = await mod("app/api/staff/session/route.ts");
{
  const r = await call(route.POST(req("POST", { body: { accessToken: token("reviewer") } })));
  assert.equal(r.status, 503);
  assert.equal(r.cookie, null);
  ok("without STAFF_SESSION_SECRET and Supabase configured, staff sign-in is refused (503)");
}

process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-role-key-not-real";
process.env.STAFF_SESSION_SECRET = randomBytes(32).toString("base64url");
const access = await mod("lib/staff/access.ts");

// 2. Sign-in
let reviewerCookie;
let adminCookie;
{
  assert.equal((await call(route.POST(req("POST", { body: { accessToken: token("reviewer") }, headers: { origin: "https://evil.example" } })))).status, 403, "cross-origin");
  assert.equal((await call(route.POST(req("POST", { body: { accessToken: "not-a-real-token-at-all" } })))).status, 401, "unverifiable token");
  assert.equal((await call(route.POST(req("POST", { body: {} })))).status, 400, "no token");

  const outsider = await call(route.POST(req("POST", { body: { accessToken: token("outsider") } })));
  assert.equal(outsider.status, 403);
  assert.equal(outsider.cookie, null);
  const inactive = await call(route.POST(req("POST", { body: { accessToken: token("inactive") } })));
  assert.equal(inactive.status, 403);
  const refused = await audits("staff.sign_in_refused");
  assert.deepEqual(refused.map((a) => [a.actor_user_id, a.details.reason]), [[ids.outsider, "not_staff"], [ids.inactive, "inactive"]]);

  const reviewer = await call(route.POST(req("POST", { body: { accessToken: token("reviewer") } })));
  assert.equal(reviewer.status, 200);
  assert.deepEqual(reviewer.json, { staff: { displayName: "Rita Reviewer", role: "reviewer" } });
  assert.ok(reviewer.cookie);
  const setCookie = reviewer.res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=strict/i);
  reviewerCookie = reviewer.cookie;

  const adminNoMfa = await call(route.POST(req("POST", { body: { accessToken: token("admin", "aal1") } })));
  assert.deepEqual([adminNoMfa.status, adminNoMfa.json.error, adminNoMfa.cookie], [403, "mfa_required", null]);
  const admin = await call(route.POST(req("POST", { body: { accessToken: token("admin", "aal2") } })));
  assert.equal(admin.status, 200);
  adminCookie = admin.cookie;

  const signedIn = await audits("staff.signed_in");
  assert.deepEqual(signedIn.slice(-2).map((a) => [a.actor_name, a.actor_role, a.details.aal]), [["Rita Reviewer", "reviewer", "aal1"], ["Ada Admin", "admin", "aal2"]]);
  ok("sign-in: cross-origin, unverifiable or missing tokens refused; non-staff and inactive refused (and audited); reviewer gets an HttpOnly SameSite=Strict session; admin needs the authenticator app (aal2); sign-ins audited");
}

// 3. Every request re-checks the person: roles, deactivation, sign out everywhere
{
  const who = async (cookie) => (await call(route.GET(req("GET", { cookie })))).json.staff;
  assert.deepEqual(await who(reviewerCookie), { displayName: "Rita Reviewer", role: "reviewer" });
  assert.equal(await who(reviewerCookie.replace(/.$/, (c) => (c === "A" ? "B" : "A"))), null, "tampered cookie");
  assert.equal(await who(`${ids.admin}.1.9999999999.${"A".repeat(43)}`), null, "forged cookie");

  const check = (cookie, role, opts) => access.requireStaff(new Request(`http://${H}/x`, { headers: { host: H, cookie: `disasterph_staff=${cookie}` } }), role, opts);
  assert.equal((await check(reviewerCookie, "reviewer")).ok, true);
  assert.deepEqual(await check(reviewerCookie, "moderator"), { ok: false, status: 403, error: "Not allowed for your role" });
  assert.equal((await check(adminCookie, "moderator")).ok, true, "admin can do what a moderator can");
  assert.equal((await check("", "reviewer")).status, 401);

  await db.query("update public.staff_members set role = 'moderator' where user_id = $1", [ids.reviewer]);
  assert.equal((await check(reviewerCookie, "moderator")).ok, true, "a role change applies at once");
  await db.query("update public.staff_members set active = false, deactivated_at = now() where user_id = $1", [ids.reviewer]);
  assert.equal(await who(reviewerCookie), null, "deactivated: the session stops working at once");
  await db.query("update public.staff_members set active = true, deactivated_at = null where user_id = $1", [ids.reviewer]);
  assert.ok(await who(reviewerCookie));
  await db.query("update public.staff_members set session_version = session_version + 1 where user_id = $1", [ids.reviewer]);
  assert.equal(await who(reviewerCookie), null, "sign out everywhere: older sessions end");
  ok("each request re-reads the person: role hierarchy enforced; role changes, deactivation and 'sign out everywhere' apply at once; tampered or forged cookies rejected");
}

// 4. No sign-in that the audit log does not record
{
  await db.exec("alter table public.audit_log rename to audit_log_off");
  const r = await call(route.POST(req("POST", { body: { accessToken: token("moderator") } })));
  await db.exec("alter table public.audit_log_off rename to audit_log");
  assert.equal(r.status, 503);
  assert.equal(r.cookie, null);
  ok("if the audit log cannot be written, the sign-in is refused (no session)");
}

// 5. Sign out
{
  const r = await call(route.DELETE(req("DELETE", { cookie: adminCookie })));
  assert.equal(r.status, 200);
  assert.match(r.res.headers.get("set-cookie") ?? "", /disasterph_staff=;.*Max-Age=0/i);
  assert.equal((await audits("staff.signed_out")).at(-1).actor_name, "Ada Admin");
  ok("sign out clears the cookie and is audited");
}

// 6. Rate limit on sign-in attempts
{
  const ip = { "x-forwarded-for": "10.9.9.9" };
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await call(route.POST(req("POST", { body: { accessToken: "x".repeat(30) }, headers: ip })))).status);
  assert.deepEqual(statuses.slice(-2), [401, 429], "10 attempts per 15 minutes, then 429");
  ok("sign-in attempts are rate-limited per client (10 per 15 minutes)");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
