import assert from "node:assert/strict";
import { freshDb, asRole, sql } from "./db.mjs";
const log = [];
const ok = (m) => log.push("PASS " + m);
const ins = `insert into community_reports (category,title,description,latitude,longitude,location_label,reporter_name,status,moderated_by)
             values ('flooding','fixture','d',14.6,121.0,'Manila','Fixture Reporter',$1,$2) returning id,status,moderated_by`;

// ── A. Baseline: 001 only (documents the exposure being fixed) ──
{
  const db = await freshDb({ migrations: ["001_community_reports.sql"] });
  const a = await asRole(db, "anon", ins, ["approved", "attacker"]);
  assert.equal(a.rows?.[0]?.status, "approved"); ok("[001 only] anon can insert a pre-approved report (exposure confirmed)");
  const u = await asRole(db, "anon", "update community_reports set status='approved'");
  assert.ok(!u.error && u.affected >= 1); ok("[001 only] anon can change moderation status (exposure confirmed)");
  const s = await asRole(db, "anon", "select reporter_name from community_reports");
  assert.ok(s.rows.length >= 1); ok("[001 only] anon can read reporter_name (exposure confirmed)");
  const d = await asRole(db, "anon", "delete from community_reports");
  assert.ok(!d.error && d.affected >= 1); ok("[001 only] anon can delete reports (exposure confirmed)");
}

// ── B. Upgrade path: 001 with existing rows, then 003 (run twice for idempotency) ──
const db = await freshDb({ migrations: ["001_community_reports.sql"] });
await db.exec(`insert into community_reports (category,title,latitude,longitude,location_label,reporter_name,status)
  values ('flooding','existing approved',14.6,121,'Manila','R1','approved'),
         ('damage','existing pending',14.6,121,'Manila','R2','pending'),
         ('other','existing rejected',14.6,121,'Manila','R3','rejected')`);
await db.exec(sql("003_lock_down_community_reports.sql"));
await db.exec(sql("003_lock_down_community_reports.sql"));
ok("003 applies cleanly on top of 001 and is re-runnable");
const kept = await db.query("select status, count(*)::int n from community_reports group by status order by status");
assert.deepEqual(kept.rows, [{ status: "approved", n: 1 }, { status: "pending", n: 1 }, { status: "rejected", n: 1 }]);
ok("existing reports and their statuses are preserved by 003");

const grants = await db.query(`select grantee, privilege_type from information_schema.role_table_grants
  where table_name='community_reports' and grantee in ('anon','authenticated','PUBLIC')`);
assert.equal(grants.rows.length, 0); ok("no table privileges remain for anon/authenticated/PUBLIC");
const pol = await db.query("select policyname from pg_policies where tablename='community_reports'");
assert.equal(pol.rows.length, 0); ok("permissive prototype policies removed");
const rls = await db.query("select relrowsecurity from pg_class where relname='community_reports'");
assert.equal(rls.rows[0].relrowsecurity, true); ok("RLS still enabled");

for (const role of ["anon", "authenticated"]) {
  for (const [what, q, p] of [
    ["read any rows (incl. pending/rejected)", "select id from community_reports", []],
    ["read approved rows directly", "select id from community_reports where status='approved'", []],
    ["insert directly (bypassing API validation/rate limit)", ins, ["pending", null]],
    ["change moderation status", "update community_reports set status='approved' where status='pending'", []],
    ["delete reports", "delete from community_reports", []],
  ]) {
    const r = await asRole(db, role, q, p);
    assert.match(r.error ?? "", /permission denied/, `${role} ${what}: ${JSON.stringify(r)}`);
    ok(`[001+003] ${role} cannot ${what} (permission denied)`);
  }
  const f = await asRole(db, role, "select public.community_reports_force_pending()");
  assert.ok(f.error); ok(`[001+003] ${role} cannot execute the trigger function`);
}

const sr = await asRole(db, "service_role", ins, ["approved", "smuggled"]);
assert.equal(sr.rows[0].status, "pending"); assert.equal(sr.rows[0].moderated_by, null);
ok("[001+003] insert forced to pending with moderation fields cleared, even for service_role");
const all = await asRole(db, "service_role", "select status from community_reports");
assert.equal(all.rows.length, 4); ok("[001+003] service_role (server routes) can read the full queue");
const up = await asRole(db, "service_role", "update community_reports set status='approved', moderated_by='Moderator' where id=$1 returning status", [sr.rows[0].id]);
assert.equal(up.rows[0].status, "approved"); ok("[001+003] service_role can approve (moderation still possible)");
const del = await asRole(db, "service_role", "delete from community_reports where id=$1", [sr.rows[0].id]);
assert.equal(del.affected, 1); ok("[001+003] service_role can delete");

// ── C. Fresh install path: 001 then 003 on an empty database ──
const fresh = await freshDb({ migrations: ["001_community_reports.sql", "003_lock_down_community_reports.sql"] });
const fr = await asRole(fresh, "anon", "select 1 from community_reports");
assert.match(fr.error, /permission denied/); ok("fresh install (001 then 003) is locked down");

console.log(log.join("\n")); console.log(`DB TESTS: ${log.length} passed`);
