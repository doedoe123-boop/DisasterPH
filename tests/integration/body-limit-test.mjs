// Regression: /api/push/subscriptions enforces its 8 KB limit in BYTES while
// reading, for POST and DELETE, with and without Content-Length.
// Run: npm run test:integration -- body-limit-test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const { NextRequest } = await import(new URL(ROOT_URL + "/node_modules/next/server.js").href);
const route = await import(new URL(ROOT_URL + "/src/app/api/push/subscriptions/route.ts").href);
delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; // in-memory store

const LIMIT = 8 * 1024;
const enc = new TextEncoder();
const log = [];
const ok = (m) => log.push("PASS " + m);
let ip = 0;
const b64 = (b) => b.toString("base64url");
const sub = () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/limit-${b64(randomBytes(6))}`, expirationTime: null, keys: { p256dh: b64(Buffer.concat([Buffer.from([4]), randomBytes(64)])), auth: b64(randomBytes(16)) } });
const prefs = (o = {}) => ({ enabled: true, webPushEnabled: true, minSeverity: "warning", regions: ["NCR"], escalations: true, newPlaceImpacts: true, ...o });

/** Streamed body (no Content-Length). Records how many chunks were pulled and whether it was cancelled. */
function streamOf(chunks, { infinite = false } = {}) {
  const stats = { pulled: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream({
    pull(ctrl) {
      if (!infinite && i >= chunks.length) return ctrl.close();
      stats.pulled += 1;
      ctrl.enqueue(infinite ? chunks[0] : chunks[i++]);
    },
    cancel() { stats.cancelled = true; },
  }, { highWaterMark: 0 });
  return { stream, stats };
}
function req(method, body, { contentLength } = {}) {
  const headers = { host: "localhost:3000", "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ip / 250)}.${ip % 250}` };
  if (contentLength !== undefined) headers["content-length"] = String(contentLength);
  return new NextRequest("http://localhost:3000/api/push/subscriptions", { method, headers, body, duplex: "half" });
}
const handler = { POST: route.POST, DELETE: route.DELETE };
async function call(method, body, opts) { const r = await handler[method](req(method, body, opts)); let j = null; try { j = await r.json(); } catch {} return { status: r.status, json: j }; }
/** JSON object padded to exactly n bytes with the given filler character. */
function padded(n, filler = "x", base = {}) {
  const shell = JSON.stringify({ ...base, pad: "" });
  const fillBytes = enc.encode(filler).length;
  const room = n - enc.encode(shell).length;
  assert.ok(room % fillBytes === 0, "pick n so the filler fits exactly");
  const s = JSON.stringify({ ...base, pad: filler.repeat(room / fillBytes) });
  assert.equal(enc.encode(s).length, n);
  return s;
}

for (const method of ["POST", "DELETE"]) {
  // Declared Content-Length over the limit: rejected before reading anything.
  {
    const { stream, stats } = streamOf([enc.encode("{")], { infinite: true });
    const r = await call(method, stream, { contentLength: LIMIT + 1 });
    assert.equal(r.status, 413); assert.equal(stats.pulled, 0);
    ok(`[${method}] Content-Length ${LIMIT + 1} -> 413 without reading the body`);
  }
  // No Content-Length, endless stream: stops as soon as the limit is crossed.
  {
    const { stream, stats } = streamOf([enc.encode("a".repeat(1000))], { infinite: true });
    const r = await call(method, stream);
    assert.equal(r.status, 413); assert.ok(stats.cancelled, "stream cancelled"); assert.ok(stats.pulled <= 10, `pulled ${stats.pulled} chunks`);
    ok(`[${method}] no Content-Length, endless 1000-byte chunks -> 413 after ${stats.pulled} chunks (${stats.pulled * 1000} bytes), stream cancelled`);
  }
  // Content-Length understated (lies small): counting still stops it.
  {
    const { stream, stats } = streamOf([enc.encode("a".repeat(1000))], { infinite: true });
    const r = await call(method, stream, { contentLength: 10 });
    assert.equal(r.status, 413); assert.ok(stats.cancelled);
    ok(`[${method}] understated Content-Length -> 413 by counted bytes`);
  }
  // Multibyte: fewer than 8192 characters but more than 8192 bytes.
  for (const [label, ch] of [["2-byte é", "é"], ["3-byte ₱", "₱"], ["4-byte 🌊", "🌊"]]) {
    const text = JSON.stringify({ pad: ch.repeat(4100) });
    assert.ok(text.length < LIMIT * 2 && enc.encode(text).length > LIMIT);
    const { stream, stats } = streamOf([enc.encode(text)]);
    const r = await call(method, stream);
    assert.equal(r.status, 413, label); assert.ok(stats.cancelled);
    ok(`[${method}] ${label}: ${text.length} JS chars / ${enc.encode(text).length} bytes, no Content-Length -> 413`);
  }
  // Boundary: exactly 8192 bytes is read (then fails validation, not size); 8193 is 413.
  {
    let { stream } = streamOf([enc.encode(padded(LIMIT, "é"))]);
    let r = await call(method, stream);
    assert.notEqual(r.status, 413); assert.equal(r.status, 400);
    ({ stream } = streamOf([enc.encode(padded(LIMIT + 1, "x"))]));
    r = await call(method, stream);
    assert.equal(r.status, 413);
    ok(`[${method}] boundary: exactly ${LIMIT} bytes (multibyte) accepted for parsing (400 validation), ${LIMIT + 1} bytes -> 413`);
  }
  // Invalid UTF-8 -> 400
  {
    const { stream } = streamOf([new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])]);
    const r = await call(method, stream);
    assert.equal(r.status, 400);
    ok(`[${method}] invalid UTF-8 -> 400`);
  }
}

// Valid multibyte request split byte-by-byte across chunks still works end to end.
{
  const s = sub();
  const body = enc.encode(JSON.stringify({ subscription: s, preferences: prefs({ regions: ["Rehiyon ñ 🌊"] }) }));
  const chunks = Array.from(body, (b) => new Uint8Array([b]));
  let { stream } = streamOf(chunks);
  let r = await call("POST", stream);
  assert.equal(r.status, 201); assert.deepEqual(r.json.data.regions, ["Rehiyon ñ 🌊"]);
  ok(`POST valid multibyte body streamed 1 byte per chunk (${body.length} chunks) -> 201, text intact`);
  ({ stream } = streamOf(Array.from(enc.encode(JSON.stringify({ subscription: { endpoint: s.endpoint, keys: { auth: s.keys.auth } } })), (b) => new Uint8Array([b]))));
  r = await call("DELETE", stream);
  assert.equal(r.status, 200);
  ok("DELETE owner proof streamed 1 byte per chunk -> 200");
}

console.log(log.join("\n"));
console.log(`BODY LIMIT TESTS: ${log.length} passed`);
