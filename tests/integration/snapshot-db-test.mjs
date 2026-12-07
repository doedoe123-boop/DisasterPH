// supabase/005_incidents_snapshot.sql on PGlite (Supabase roles and default grants emulated).
// npm run test:integration -- snapshot-db-test.mjs
import assert from "node:assert/strict";
import { asRole, freshDb } from "./db.mjs";

const ok = (m) => console.log("PASS " + m);
const db = await freshDb({ migrations: ["005_incidents_snapshot.sql"] });
const save = (role, at, payload) =>
  asRole(db, role, "select public.save_incidents_snapshot($1::timestamptz, $2::jsonb) as saved", [at, JSON.stringify(payload)]);
const row = async () => (await asRole(db, "service_role", "select generated_at, payload from incidents_snapshot")).rows;

// RLS on.
const rls = (await db.query("select relrowsecurity from pg_class where relname = 'incidents_snapshot'")).rows[0].relrowsecurity;
assert.equal(rls, true);
ok("RLS enabled");

// First save, then newer wins, older and equal are refused.
let r = await save("service_role", "2026-12-03T06:00:00Z", { version: 1, n: 1 });
assert.equal(r.rows?.[0].saved, true, JSON.stringify(r));
r = await save("service_role", "2026-12-03T06:01:00Z", { version: 1, n: 2 });
assert.equal(r.rows[0].saved, true);
r = await save("service_role", "2026-12-03T06:00:30Z", { version: 1, n: 3 });
assert.equal(r.rows[0].saved, false);
r = await save("service_role", "2026-12-03T06:01:00Z", { version: 1, n: 4 });
assert.equal(r.rows[0].saved, false);
let rows = await row();
assert.equal(rows.length, 1);
assert.equal(rows[0].payload.n, 2);
ok("guarded save: first and newer written; older and same-age refused; one row");

// The single-row check.
r = await asRole(db, "service_role", "insert into incidents_snapshot (id, generated_at, payload) values (2, now(), '{}')");
assert.match(r.error ?? "", /check/i);
ok("only row id 1 allowed");

// Browser roles: no read, no write, no function.
for (const role of ["anon", "authenticated"]) {
  const sel = await asRole(db, role, "select * from incidents_snapshot");
  assert.ok(sel.error || sel.rows.length === 0, `${role} read: ${JSON.stringify(sel)}`);
  const ins = await asRole(db, role, "update incidents_snapshot set payload = '{}'");
  assert.ok(ins.error || ins.affected === 0, `${role} write`);
  const fn = await save(role, "2027-01-01T00:00:00Z", { version: 1, n: 99 });
  assert.match(fn.error ?? "", /permission denied/i, `${role} rpc: ${JSON.stringify(fn)}`);
}
rows = await row();
assert.equal(rows[0].payload.n, 2);
ok("anon and authenticated: cannot read, write or call save_incidents_snapshot");

// Today's payload size (from /api/incidents, if saved alongside).
const big = { version: 1, incidents: Array.from({ length: 70 }, (_, i) => ({ id: "x" + i, metadata: { a: "y".repeat(600) } })), health: [], tsunamiInfos: [] };
r = await save("service_role", "2026-12-03T07:00:00Z", big);
assert.equal(r.rows[0].saved, true);
const size = (await db.query("select pg_column_size(payload) as stored, length(payload::text) as text from incidents_snapshot")).rows[0];
console.log("stored bytes (TOAST-compressed):", size.stored, "text bytes:", size.text);
ok("large payload saved");
