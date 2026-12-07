// PHIVOLCS earthquake source. Run: npm run test:integration -- phivolcs-test.mjs
// Fixture: fixtures/phivolcs-2026-11-23.html (real page saved 2026-11-23 08:55 PHT).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

const { parsePhivolcsTable, parsePhtDateTime, phivolcsRowsToIncidents, EQ_MIN_MAGNITUDE, EQ_WINDOW_DAYS } = await mod("lib/ingest/phivolcs.ts");
const store = await mod("lib/ingest/store.ts");
// Every source due again (pacing is per source since the snapshot change), as a fresh start.
const forceRefresh = () => { const st = store.exportStore(); store.importStore({ ...st, health: st.health.map((h) => ({ ...h, last_fetch_at: null })) }); store.setDataTime(0); };
const { sameQuake, ensureFreshData } = await mod("lib/ingest/scheduler.ts");
const { sourceInfo } = await mod("lib/source-info.ts");
const html = readFileSync(new URL("./fixtures/phivolcs-2026-11-23.html", import.meta.url), "utf8");
const SNAP = Date.parse("2026-11-23T00:55:00Z");

// 1. Time parsing (PHT -> UTC)
assert.equal(new Date(parsePhtDateTime("23 November 2026 - 08:23 AM")).toISOString(), "2026-11-23T00:23:00.000Z");
assert.equal(new Date(parsePhtDateTime("01 November 2026 - 12:05 AM")).toISOString(), "2026-10-31T16:05:00.000Z");
assert.equal(new Date(parsePhtDateTime("21 November 2026 - 12:30 PM")).toISOString(), "2026-11-21T04:30:00.000Z");
assert.equal(parsePhtDateTime("2026-11-23 08:23"), null);
assert.equal(parsePhtDateTime("23 Smarch 2026 - 08:23 AM"), null);
ok("Philippine Time parsing: AM/PM, 12 AM/PM edge cases, month rollover to UTC, bad input rejected");

// 2. Real page
const rows = parsePhivolcsTable(html);
assert.equal(rows.length, 1345);
assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, "ids unique");
const first = rows[0];
assert.deepEqual(
  { id: first.id, time: first.time, lat: first.latitude, lon: first.longitude, depth: first.depthKm, mag: first.magnitude, place: first.place, no: first.bulletinNo },
  { id: "20261123T002356Z", time: "2026-11-23T00:23:56.000Z", lat: 13.58, lon: 120.58, depth: 128, mag: 2.8, place: "021 km N 46° W of Abra De Ilog (Occidental Mindoro)", no: 1 },
);
assert.equal(first.bulletinUrl, "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/2026_1123_002356_B1.html");
assert.ok(rows.every((r) => r.bulletinUrl === null || r.bulletinUrl.startsWith("https://earthquake.phivolcs.dost.gov.ph/")));
const minuteOnly = rows.find((r) => r.bulletinUrl?.includes("2026_1121_0650_B1"));
assert.equal(minuteOnly.time, "2026-11-21T06:50:00.000Z");
ok(`real PHIVOLCS page: ${rows.length} rows, unique stable ids, exact first row, bulletin links on the PHIVOLCS host, minute-only file names handled`);

// 3. Display window
const incs = phivolcsRowsToIncidents(rows, SNAP);
assert.equal(incs.length, 58);
assert.ok(incs.every((i) => i.metadata.magnitude >= EQ_MIN_MAGNITUDE && SNAP - Date.parse(i.started_at) <= EQ_WINDOW_DAYS * 86400000));
const i0 = incs[0];
assert.equal(i0.source, "PHIVOLCS");
assert.match(i0.title, /^M\d\.\d · /);
assert.equal(i0.metadata.data_source, "PHIVOLCS");
assert.ok(typeof i0.region === "string" && i0.region.length > 0);
const info = sourceInfo(i0);
assert.equal(info.publisher, "PHIVOLCS");
assert.match(info.recordUrl, /^https:\/\/earthquake\.phivolcs\.dost\.gov\.ph\/2026_Earthquake_Information\//);
ok("58 quakes M3.0+ in the last 7 days; labelled PHIVOLCS with publisher PHIVOLCS and the official bulletin as the record link");

// 4. Hostile / broken input
assert.throws(() => parsePhivolcsTable("<html><body>Maintenance</body></html>"), /layout not recognised/);
assert.throws(() => parsePhivolcsTable("<table><tr><th>Date - Time</th><th>Latitude</th></tr></table>"), /no earthquake rows/);
const evil = `<table><tr><th>Date - Time</th><th>Latitude</th></tr>
<tr><td><a href="https://evil.example/x_B1.html">23 November 2026 - 08:23 AM</a></td><td>13.5</td><td>120.5</td><td>10</td><td>4.0</td><td>Somewhere <script>x</script></td></tr>
<tr><td>bad date</td><td>13.5</td><td>120.5</td><td>10</td><td>4.0</td><td>x</td></tr>
<tr><td>23 November 2026 - 08:24 AM</td><td>95</td><td>120.5</td><td>10</td><td>4.0</td><td>x</td></tr>
<tr><td>23 November 2026 - 08:25 AM</td><td>13.5</td><td>120.5</td><td>10</td><td></td><td>x</td></tr></table>`;
const er = parsePhivolcsTable(evil);
assert.equal(er.length, 1);
assert.equal(er[0].bulletinUrl, null, "off-host link dropped");
assert.equal(er[0].place, "Somewhere x", "markup stripped to text");
ok("layout change throws (so the fallback runs); bad dates, impossible coordinates and blank magnitudes skipped; off-host links dropped; markup stripped");

// 5. Store: revisions replace, month rollover kept, old dropped
const q = (id, iso, mag = 4) => ({ id: `PHIVOLCS:${id}`, source: "PHIVOLCS", external_id: id, event_type: "earthquake", title: "t", description: "", latitude: 10, longitude: 122, severity: "watch", region: "r", started_at: iso, updated_at: iso, metadata: { magnitude: mag } });
const now = Date.parse("2026-12-01T02:00:00Z"); // 1 Dec 10:00 PHT
store.replaceSourceIncidents("PHIVOLCS", [q("a", "2026-11-30T10:00:00Z", 4.1), q("b", "2026-12-01T00:30:00Z"), q("old", "2026-11-20T00:00:00Z")], { maxAgeMs: 7 * 864e5 }, now);
store.replaceSourceIncidents("PHIVOLCS", [q("b", "2026-12-01T00:30:00Z", 4.6)], {
  keep: (inc) => new Date(Date.parse(inc.started_at) + 8 * 36e5).toISOString().slice(0, 7) !== "2026-12",
  maxAgeMs: 7 * 864e5,
}, now);
const ids = store.getIncidents().filter((i) => i.source === "PHIVOLCS").map((i) => `${i.external_id}:${i.metadata.magnitude}`).sort();
assert.deepEqual(ids, ["a:4.1", "b:4.6"]);
ok("store: a revised bulletin replaces the old magnitude; last month's quake kept after the monthly list rolls over; quakes older than 7 days dropped");

// 6. Same-quake matching for the fallback
const at = (iso, lat, lon) => ({ started_at: iso, latitude: lat, longitude: lon });
assert.equal(sameQuake(at("2026-11-23T00:00:00Z", 10, 122), at("2026-11-23T00:01:10Z", 10.4, 122.3)), true);
assert.equal(sameQuake(at("2026-11-23T00:00:00Z", 10, 122), at("2026-11-23T00:03:00Z", 10, 122)), false);
assert.equal(sameQuake(at("2026-11-23T00:00:00Z", 10, 122), at("2026-11-23T00:00:30Z", 12, 122)), false);
ok("same quake = within 2 minutes and 100 km");

// 7. Scheduler: fallback to USGS when PHIVOLCS fails, back when it recovers
const usgsBody = { features: [
  { id: "us1", properties: { mag: 4.5, place: "near X", time: Date.now() - 3600e3, url: "https://earthquake.usgs.gov/earthquakes/eventpage/us1" }, geometry: { coordinates: [125, 7, 10] } },
  { id: "us2", properties: { mag: 4.0, place: "dupe", time: Date.parse("2026-12-01T00:30:20Z"), url: "https://earthquake.usgs.gov/x" }, geometry: { coordinates: [122.05, 10.05, 10] } },
] };
let phivolcsUp = false;
// PHIVOLCS uses node:https (see https-text.ts); swap the fetcher for the test.
const { earthquakeFetchers } = await mod("lib/ingest/scheduler.ts");
// Since map phase 3b the refresh reads M4+ bulletins; keep this test offline.
(await mod("lib/ingest/phivolcs-eq-bulletin.ts")).bulletinFetcher.fetch = async () => { throw new Error("offline test"); };
earthquakeFetchers.phivolcs = async () => {
  if (!phivolcsUp) throw new Error("PHIVOLCS earthquake page returned 503");
  return phivolcsRowsToIncidents(parsePhivolcsTable(html), SNAP);
};
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.startsWith("https://earthquake.usgs.gov")) return new Response(JSON.stringify(usgsBody), { status: 200 });
  if (u.includes("pagasa")) return new Response("<html>No Active Tropical Cyclone</html>", { status: 200 });
  return new Response(JSON.stringify({ events: [] }), { status: 200 });
};
forceRefresh();
await ensureFreshData();
let all = store.getIncidents();
let usgs = all.filter((i) => i.source === "USGS");
assert.deepEqual(usgs.map((i) => i.external_id), ["us1"], "USGS fills the gap, skipping the quake PHIVOLCS already has");
assert.equal(sourceInfo(usgs[0]).publisher, "USGS");
let health = store.getSourceHealth();
assert.equal(health.find((s) => s.source === "PHIVOLCS").status, "degraded");
assert.match(health.find((s) => s.source === "USGS").notes, /fallback while PHIVOLCS is unavailable/i);
ok("PHIVOLCS down: last PHIVOLCS quakes stay, USGS fills the gap labelled as USGS (duplicate skipped), status shows PHIVOLCS degraded + USGS fallback note");

phivolcsUp = true;
forceRefresh();
await ensureFreshData();
all = store.getIncidents();
assert.equal(all.filter((i) => i.source === "USGS").length, 0);
health = store.getSourceHealth();
assert.equal(health.find((s) => s.source === "USGS"), undefined);
assert.equal(health.find((s) => s.source === "PHIVOLCS").status, "healthy");
assert.match(health.find((s) => s.source === "PHIVOLCS").notes, /earthquakes of magnitude 3\.0 or higher in the last 7 days \(PHIVOLCS\)/);
ok("PHIVOLCS back: USGS records and status removed, PHIVOLCS healthy with a plain note");

// 8. Pinned intermediate certificate: genuine, chains to a root Node trusts
{
  const { X509Certificate } = await import("node:crypto");
  const tls = await import("node:tls");
  const { GLOBALSIGN_GCC_R46_OV_TLS_CA_2025: pem, fetchPhivolcsText } = await mod("lib/ingest/https-text.ts");
  const cert = new X509Certificate(pem);
  assert.equal(cert.fingerprint256, "D1:60:E2:DE:4E:56:CB:10:B6:6C:1C:B0:AD:CB:79:CF:93:C7:8D:CD:9D:B3:0C:20:18:22:02:62:C0:40:63:F9");
  assert.ok(cert.ca);
  const root = tls.rootCertificates.map((c) => new X509Certificate(c)).find((x) => x.subject === cert.issuer);
  assert.ok(root, "issuer is one of Node's trusted roots");
  assert.ok(cert.verify(root.publicKey), "signed by that root");
  assert.ok(Date.parse(cert.validTo) > Date.now());
  await assert.rejects(fetchPhivolcsText("https://evil.example/"), /Not a PHIVOLCS https URL/);
  await assert.rejects(fetchPhivolcsText("http://earthquake.phivolcs.dost.gov.ph/"), /Not a PHIVOLCS https URL/);
  ok("pinned GlobalSign intermediate: fingerprint matches, is a CA, signed by GlobalSign Root R46 from Node's trust store, not expired; helper refuses non-PHIVOLCS and non-https URLs");

  const zlib = await import("node:zlib");
  const { decodeBody } = await mod("lib/ingest/https-text.ts");
  assert.equal(decodeBody(zlib.gzipSync(html), "gzip", 12 * 1024 * 1024), html);
  assert.equal(decodeBody(zlib.deflateSync("abc"), "deflate", 100), "abc");
  assert.equal(decodeBody(Buffer.from("plain"), undefined, 100), "plain");
  assert.throws(() => decodeBody(zlib.gzipSync(Buffer.alloc(5_000_000)), "gzip", 1_000_000), /buffer|length|RangeError|Cannot create/i);
  assert.throws(() => decodeBody(Buffer.from("x"), "compress", 100), /Unsupported content encoding/);
  ok("gzip/deflate/plain bodies decoded; a 5 MB gzip bomb is refused at the 1 MB cap; unknown encodings rejected");
}

console.log(log.join("\n"));
console.log(`PHIVOLCS TESTS: ${log.length} passed`);
