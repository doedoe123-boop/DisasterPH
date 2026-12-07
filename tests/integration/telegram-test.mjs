// Telegram channel posts from the every-minute tsunami route, against a fake Telegram API.
// Run: npm run test:integration -- telegram-test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

// Fake Telegram: record calls; answer with the status set per test.
const FAKE_TOKEN = "1234567:" + "A".repeat(35);
const calls = [];
let reply = { status: 200 };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith("https://api.telegram.org/")) return realFetch(url, init);
  calls.push({ url: u, body: JSON.parse(init.body) });
  if (reply.throws) throw new Error("connect ECONNREFUSED " + u); // an error text that contains the URL (and token)
  return new Response(JSON.stringify({ ok: reply.status === 200 }), { status: reply.status });
};

delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; // in-memory claims
delete process.env.NEXT_PUBLIC_BACKGROUND_PUSH; // web push off: Telegram works on its own
const SECRET = randomBytes(32).toString("base64url");
process.env.CRON_SECRET = SECRET;

const T = await mod("lib/telegram.ts");
const scheduler = await mod("lib/ingest/scheduler.ts");
const route = await mod("app/api/cron/tsunami/route.ts");
const { tsunamiPushAlerts } = await mod("lib/tsunami-push.ts");

const fx = JSON.parse(readFileSync(new URL("./fixtures/tsunami-incidents.json", import.meta.url), "utf8"));
const at = new Date(Date.now() - 20 * 60_000).toISOString();
const events = fx.events.map((e) => ({ ...e, updated_at: at }));
scheduler.tsunamiFetchers.page = async () => ({ infos: [], events, note: "fixture", uncertain: false });
const call = async () => {
  const r = await route.GET(new Request("http://localhost/api/cron/tsunami", { headers: { authorization: `Bearer ${SECRET}` } }));
  const raw = await r.text();
  return { status: r.status, json: JSON.parse(raw), raw };
};
// Forced PHIVOLCS checks run at most once per 20 s: move the app's clock on
// instead of waiting (Date.now is all the throttle reads).
let skew = 0;
const realNow = Date.now;
Date.now = () => realNow() + skew;
const wait20 = async () => {
  skew += 20_100;
};

// 1. Settings
{
  delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHANNEL_ID;
  assert.equal(T.telegramConfigured(), false);
  process.env.TELEGRAM_BOT_TOKEN = "not-a-token"; process.env.TELEGRAM_CHANNEL_ID = "@DisasterAlertsPH";
  assert.equal(T.telegramConfigured(), false, "malformed token");
  process.env.TELEGRAM_BOT_TOKEN = ` ${FAKE_TOKEN}\n`; process.env.TELEGRAM_CHANNEL_ID = "@x"; // too short a channel name
  assert.equal(T.telegramConfigured(), false);
  process.env.TELEGRAM_CHANNEL_ID = "-1001234567890";
  assert.equal(T.telegramConfigured(), true, "numeric channel id; spaces around the token ignored");
  process.env.TELEGRAM_CHANNEL_ID = "@DisasterAlertsPH";
  assert.equal(T.telegramConfigured(), true);
  ok("configured only with a well-formed token and an @channel or numeric id (spaces trimmed)");
}

// 2. The post text
{
  const [warning, advisory] = tsunamiPushAlerts(events);
  const w = T.telegramText(warning);
  assert.match(w, /^🔴 PHIVOLCS: TSUNAMI WARNING\n/);
  assert.ok(w.includes(warning.message));
  assert.match(w, /\nPHIVOLCS: https:\/\/tsunami\.phivolcs\.dost\.gov\.ph\//);
  assert.match(w, /\nDisasterPH: https:\/\/disaster-ph\.vercel\.app\/pulse\/PHIVOLCS%3Atsunami-/);
  assert.match(w, /Unofficial relay; may be delayed\./);
  const a = T.telegramText(advisory);
  assert.match(a, /^🟠 /);
  assert.match(a, /PHIVOLCS: https:\/\/tsunami\.phivolcs\.dost\.gov\.ph\/.*\.pdf/, "advisory links the newer PDF bulletin");
  const evil = T.telegramText({ ...warning, sourceUrl: "https://evil.example/x" });
  assert.doesNotMatch(evil, /evil\.example/);
  assert.ok(w.length < 3500);
  ok("post: PHIVOLCS heading and words, PHIVOLCS link (newer PDF when there is one; non-PHIVOLCS links dropped), DisasterPH page, 'unofficial relay' line");
}

// 3. Route: posts once, plain text, to the channel
{
  const r = await call();
  assert.equal(r.status, 200);
  assert.equal(r.json.push, "not_configured");
  assert.equal(r.json.telegram, "on");
  assert.deepEqual(r.json.posted.map((p) => p.ok), [true, true]);
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.url, `https://api.telegram.org/bot${FAKE_TOKEN}/sendMessage`);
    assert.equal(c.body.chat_id, "@DisasterAlertsPH");
    assert.equal(c.body.parse_mode, undefined, "plain text: no Markdown/HTML parsing");
    assert.equal(c.body.link_preview_options.is_disabled, true);
  }
  assert.ok(!r.raw.includes(FAKE_TOKEN), "token never in the response");
  await wait20();
  const again = await call();
  assert.equal(again.json.posted.length, 0);
  assert.equal(calls.length, 2);
  ok("route: both bulletins posted once as plain text to the channel, nothing again next minute; web push off does not stop Telegram; token not in the response");
}

// 4. Failures: retry on network / 429 / 5xx; not on a rejected request; token never leaks
{
  events.push({ ...events[0], id: "PHIVOLCS:tsunami-X1", external_id: "tsunami-X1" });
  reply = { throws: true };
  await wait20();
  let r = await call();
  assert.deepEqual(r.json.posted, [{ key: "telegram:tsunami:tsunami-X1:no1", ok: false, error: "network" }]);
  assert.ok(!r.raw.includes(FAKE_TOKEN), "network error text (with the URL) not passed on");
  reply = { status: 502 };
  await wait20();
  r = await call();
  assert.equal(r.json.posted[0].error, "telegram_502");
  reply = { status: 200 };
  await wait20();
  r = await call();
  assert.equal(r.json.posted[0].ok, true, "retried after network and 502 failures");

  events.push({ ...events[0], id: "PHIVOLCS:tsunami-X2", external_id: "tsunami-X2" });
  reply = { status: 403 }; // e.g. bot removed from the channel
  await wait20();
  r = await call();
  assert.equal(r.json.posted[0].error, "telegram_403");
  reply = { status: 200 };
  await wait20();
  r = await call();
  assert.equal(r.json.posted.length, 0, "a rejected post is not repeated every minute");
  ok("network error and 502 are retried next minute; a 403 (bot not allowed) is not; the error text never carries the token");
}

globalThis.fetch = realFetch;
console.log(log.join("\n"));
console.log(`${log.length} PASS`);
