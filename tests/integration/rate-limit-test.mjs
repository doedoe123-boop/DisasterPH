// Shared rate limits (supabase/006_rate_limits.sql + src/lib/rate-limit.ts),
// against the real migration in PGlite.
// Run: npm run test:integration -- rate-limit
import assert from "node:assert/strict";
import { asRole, freshDb } from "./db.mjs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

const MIGRATIONS = ["001_community_reports.sql", "003_lock_down_community_reports.sql", "006_rate_limits.sql"];
globalThis.__db = await freshDb({ migrations: MIGRATIONS });
const db = globalThis.__db;
const HEX = "a".repeat(64);
const hit = (bucket, key, max, windowSeconds) =>
  asRole(db, "service_role", "select * from public.rate_limit_hit($1, $2, $3, $4)", [bucket, key, max, windowSeconds]);

// 1. Server-only, like the other tables
{
  for (const role of ["anon", "authenticated"]) {
    assert.match((await asRole(db, role, "select * from public.rate_limit_hits")).error ?? "", /permission denied/);
    assert.match((await asRole(db, role, "select * from public.rate_limit_hit('x', $1, 5, 60)", [HEX])).error ?? "", /permission denied/);
  }
  assert.ok((await asRole(db, "service_role", "select * from public.rate_limit_hits")).rows);
  ok("anon and authenticated can neither read the table nor call the function; service_role can");
}

// 2. Counting
{
  const a = await hit("t", HEX, 2, 60);
  const b = await hit("t", HEX, 2, 60);
  const c = await hit("t", HEX, 2, 60);
  assert.deepEqual([a, b, c].map((r) => [r.rows[0].allowed, r.rows[0].hits]), [[true, 1], [true, 2], [false, 3]]);
  const retry = c.rows[0].retry_after_seconds;
  assert.ok(retry >= 1 && retry <= 60, `retry after ${retry} s, within the window`);
  const other = await hit("t", "b".repeat(64), 2, 60);
  assert.equal(other.rows[0].allowed, true, "another client has its own count");
  const otherBucket = await hit("t2", HEX, 2, 60);
  assert.equal(otherBucket.rows[0].allowed, true, "another bucket has its own count");
  ok("2 per window: 1st and 2nd allowed, 3rd refused with a retry time inside the window; clients and buckets counted apart");
}

// 3. Bad input is refused
{
  assert.match((await hit("t", "not-a-hash", 2, 60)).error ?? "", /check constraint/);
  assert.match((await hit("t", HEX, 0, 60)).error ?? "", /invalid limit/);
  assert.match((await hit("t", HEX, 2, 0)).error ?? "", /invalid limit/);
  assert.match((await hit("t", HEX, 2, 90_000)).error ?? "", /invalid limit/);
  assert.match((await hit("", HEX, 2, 60)).error ?? "", /check constraint/);
  ok("rejects a key that is not a 64-character hash, an empty bucket, and limits or windows out of range");
}

// 4. Old windows are cleared (eventually, by the function)
{
  await db.query("insert into public.rate_limit_hits (bucket, key_hash, window_start, hits) values ('old', $1, now() - interval '3 days', 9)", [HEX]);
  for (let i = 0; i < 800; i++) await hit("sweep", HEX, 1000, 60); // sweep runs on ~1 call in 50: P(no sweep) ~ 1e-7
  const left = (await db.query("select count(*)::int as n from public.rate_limit_hits where bucket = 'old'")).rows[0].n;
  assert.equal(left, 0, "a 3-day-old window was deleted");
  ok("windows older than a day are deleted by the function itself (no cron job)");
}

// 5. The routes, with Supabase configured: one shared count, no IP stored
{
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-role-key-not-real";
  const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);
  const reports = await mod("app/api/reports/route.ts");
  const RL = await mod("lib/rate-limit.ts");
  const submit = (ip, title) =>
    reports.POST(new NextRequest("http://localhost:3000/api/reports", {
      method: "POST",
      headers: { host: "localhost:3000", "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ category: "flooding", title, description: "fixture", latitude: 14.6, longitude: 121.0, location_label: "Manila (fixture)", reporter_name: "Fixture", website: "" }),
    }));
  const statuses = [];
  for (let i = 1; i <= 6; i++) statuses.push((await submit("203.0.113.7", `Report ${i}`)).status);
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429], "5 reports per 10 minutes, the 6th refused");
  const refused = await submit("203.0.113.7", "Report 7");
  assert.ok(Number(refused.headers.get("retry-after")) >= 1, "Retry-After header");
  assert.equal((await submit("198.51.100.9", "Another person")).status, 201, "a different IP is not affected");

  const rows = (await db.query("select bucket, key_hash, hits from public.rate_limit_hits where bucket = 'reports' order by hits desc")).rows;
  assert.equal(rows[0].hits, 6, "the 7th request was refused from memory, without another database write");
  assert.match(rows[0].key_hash, /^[0-9a-f]{64}$/);
  const dump = JSON.stringify((await db.query("select * from public.rate_limit_hits")).rows);
  assert.ok(!dump.includes("203.0.113.7") && !dump.includes("198.51.100.9"), "no IP address stored");

  // The count lives in Postgres, not in this process: a direct check (as from
  // another serverless instance, with an empty memory) is refused too.
  const again = await RL.checkRateLimit("reports", "203.0.113.7", { maxRequests: 5, windowMs: 600_000 });
  assert.deepEqual([again.store, again.allowed], ["database", false]);
  // IPv6: one /64 is one client, so rotating addresses inside it does not help.
  const v6 = [];
  for (let i = 1; i <= 6; i++) v6.push((await submit(`2001:db8:abcd:12::${i.toString(16)}`, `v6 ${i}`)).status);
  assert.deepEqual(v6, [201, 201, 201, 201, 201, 429], "six addresses in one /64 share a count");
  assert.equal((await submit("2001:db8:abcd:13::1", "next /64")).status, 201, "another /64 is another client");
  ok("reports route: 5 per 10 min per client across instances (count in Postgres), Retry-After set, other clients unaffected, refused repeats not written, IPv6 counted per /64, only an HMAC stored");
}

// 5b. Client keys
{
  const { clientKey } = await mod("lib/rate-limit.ts");
  assert.equal(clientKey("203.0.113.7"), "203.0.113.7");
  assert.equal(clientKey("2001:db8:abcd:12::5"), "2001:db8:abcd:12::/64");
  assert.equal(clientKey("2001:0DB8:ABCD:0012:1:2:3:4"), "2001:db8:abcd:12::/64");
  assert.equal(clientKey("[2001:db8::1]"), "2001:db8:0:0::/64");
  assert.equal(clientKey("::ffff:198.51.100.9"), "198.51.100.9", "IPv4-mapped IPv6 is the IPv4 address");
  assert.equal(clientKey("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(clientKey("unknown"), "unknown");
  ok("client keys: IPv4 as is, IPv6 by its /64 (any spelling), IPv4-mapped IPv6 as IPv4");
}

// 6. Database unavailable: falls back to in-memory limits, never blocks or throws
{
  await db.exec("drop function public.rate_limit_hit(text, text, integer, integer)");
  const RL = await mod("lib/rate-limit.ts");
  const warn = console.warn;
  const warnings = [];
  console.warn = (m) => warnings.push(String(m));
  const results = [];
  for (let i = 0; i < 3; i++) results.push(await RL.checkRateLimit("fallback", "192.0.2.1", { maxRequests: 2, windowMs: 60_000 }));
  console.warn = warn;
  assert.deepEqual(results.map((r) => [r.store, r.allowed]), [["memory", true], ["memory", true], ["memory", false]]);
  assert.ok(warnings.length <= 1, "warned at most once");
  ok("006 not run or database error: in-memory limits instead (same limit, per instance), one warning, no exception");
}

// 6b. HMAC key: RATE_LIMIT_SECRET when long enough, else the service-role key
{
  const { rateLimitSecret, MIN_RATE_LIMIT_SECRET_LENGTH } = await mod("lib/rate-limit.ts");
  delete process.env.RATE_LIMIT_SECRET;
  assert.equal(rateLimitSecret("service-key"), "service-key");
  process.env.RATE_LIMIT_SECRET = "too-short";
  assert.equal(rateLimitSecret("service-key"), "service-key", "a short value is ignored");
  const own = "r".repeat(MIN_RATE_LIMIT_SECRET_LENGTH);
  process.env.RATE_LIMIT_SECRET = ` ${own}\n`;
  assert.equal(rateLimitSecret("service-key"), own, "own secret used (spaces trimmed)");
  delete process.env.RATE_LIMIT_SECRET;
  ok("HMAC key: RATE_LIMIT_SECRET (32+ characters) when set, otherwise the service-role key");
}

// 7. Without Supabase configured: in-memory only, no database call
{
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const RL = await mod("lib/rate-limit.ts");
  const before = globalThis.__queries.length;
  const r = await RL.checkRateLimit("local", "192.0.2.2", { maxRequests: 1, windowMs: 60_000 });
  assert.deepEqual([r.store, r.allowed], ["memory", true]);
  assert.equal(globalThis.__queries.length, before, "no database query");
  ok("no Supabase configured (local development): in-memory limits, no database call");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
