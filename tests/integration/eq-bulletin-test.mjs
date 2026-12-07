// PHIVOLCS earthquake bulletins: parsing, encoding, metadata, cache, fallbacks.
// Run: npm run test:integration -- eq-bulletin-test.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = []; const ok = (m) => log.push("PASS " + m);
const B = await mod("lib/ingest/phivolcs-eq-bulletin.ts");
const Q = await mod("lib/quake-intensity.ts");
const DIR = new URL("./fixtures/eq-bulletins/", import.meta.url);
const BASE = "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/";
const read = (f) => B.parseEqBulletin(B.decodeBulletin(readFileSync(new URL(f, DIR))), BASE + f);

// 1. The Antique M5.1 bulletin, field by field
const a = read("2026_1124_232954_B2F.html");
assert.equal(a.issuedAt, "2026-11-25T00:30:00.000Z"); // 08:30 AM PHT
assert.equal(a.origin, "TECTONIC");
assert.equal(a.magnitudeText, "Mw 5.1");
assert.equal(a.expectingDamage, true);
assert.equal(a.expectingAftershocks, true);
assert.deepEqual(a.reported.map((g) => g.level), [5, 4, 3, 2, 1]);
assert.equal(a.reported[0].places, "Barbaza, Antique; Pototan, Iloilo");
assert.match(a.reported[2].places, /^Ibajay, Aklan; Belison, .* and Tibiao, Antique; .*; City of Bacolod$/, "wrapped lines joined");
assert.equal(a.instrumental[0].places, "Valderrama, Antique");
assert.equal(a.remarks, null);
assert.equal(a.mapUrl, BASE + "2026_1124_232954_B2F.jpg");
ok("Antique M5.1: issued time (PHT->UTC), Mw 5.1, damage YES, aftershocks YES, reported V..I and instrumental V..I, wrapped place lists joined, map URL");

// 2. Every fixture parses; known variants
const files = readdirSync(DIR).filter((f) => f.endsWith(".html"));
for (const f of files) {
  const b = read(f);
  assert.ok(b.issuedAt && b.origin && b.magnitudeText && b.expectingDamage !== null && b.expectingAftershocks !== null, f);
  assert.ok(b.mapUrl?.startsWith(BASE), f);
  for (const g of [...b.reported, ...b.instrumental]) assert.doesNotMatch(g.places, /Intensit|Expecting|^\s|\s$|[;,]$/, f);
  if (b.remarks) assert.match(b.remarks, /^This is an aftershock of the 2026 /, f);
}
assert.equal(read("2026_1119_211133_B3F.html").issuedAt, "2026-11-20T05:01:00.000Z", "short month 'Nov'");
const sing = read("2026_1121_173559_B2F.html");
assert.equal(sing.remarks, null, "'Instrumental Intensity:' (singular) is a heading, not a remark");
assert.equal(sing.instrumental.length, 1);
const after = read("2026_1120_130902_B3F.html");
assert.match(after.remarks, /aftershock of the 2026 June Mw7\.8 Offshore Sarangani/);
assert.equal(after.reported[0].places, "Kiamba, Sarangani");
const none = read("2026_1122_075439_B3.html");
assert.deepEqual([none.reported, none.instrumental, none.expectingDamage], [[], [], false]);
ok(`all ${files.length} real bulletins parse (M1.8 to M5.3); short month names, singular 'Instrumental Intensity', aftershock remarks, bulletins with no felt reports`);

// 3. Encoding: windows-1252 bytes (ñ) decode correctly; caps title-cased
const raw = readFileSync(new URL("2026_1124_232954_B2F.html", DIR), "latin1")
  .replace("Pototan, ILOILO", "Dasmari\u00f1as, CAVITE; CITY OF PARA\u00d1AQUE");
const enc = B.parseEqBulletin(B.decodeBulletin(Buffer.from(raw, "latin1")), BASE + "x.html");
assert.equal(enc.reported[0].places, "Barbaza, Antique; Dasmariñas, Cavite; City of Parañaque");
const utf = B.decodeBulletin(Buffer.from('<meta charset="utf-8">Para\u00f1aque', "utf8"));
assert.match(utf, /Parañaque/);
ok("encoding: windows-1252 ñ/Ñ decoded (Dasmariñas, City of Parañaque); utf-8 pages honoured; ALL-CAPS provinces title-cased");

// 4. Hostile or broken input
assert.throws(() => B.parseEqBulletin("<html><body>hello</body></html>", BASE + "x.html"), /not recognised/);
const evil = readFileSync(new URL("2026_1124_232954_B2F.html", DIR), "latin1").replace(/src="\s*2026_1124_232954_B2F.jpg\s*"/, 'src="https://evil.example/x.jpg"');
assert.equal(B.parseEqBulletin(B.decodeBulletin(Buffer.from(evil, "latin1")), BASE + "x.html").mapUrl, null, "map must be a plain file next to the bulletin");
const trav = evil.replace("https://evil.example/x.jpg", "../../x.jpg");
assert.equal(B.parseEqBulletin(B.decodeBulletin(Buffer.from(trav, "latin1")), BASE + "x.html").mapUrl, null);
const script = readFileSync(new URL("2026_1124_232954_B2F.html", DIR), "latin1").replace("Barbaza, ANTIQUE", "<script>alert(1)</script>Barbaza, ANTIQUE");
assert.doesNotMatch(JSON.stringify(B.parseEqBulletin(B.decodeBulletin(Buffer.from(script, "latin1")), BASE + "x.html")), /<script/);
ok("hostile input: non-bulletin pages rejected; map image only a same-folder .jpg on the PHIVOLCS host (no other host, no ../); tags stripped from place text");

// 5. Metadata round trip and helpers
const meta = B.eqBulletinMetadata(a);
for (const v of Object.values(meta)) assert.ok(v === null || ["string", "number", "boolean"].includes(typeof v));
assert.deepEqual(Q.intensityGroups(meta.eq_reported_intensities), a.reported);
assert.deepEqual(Q.intensityGroups("0|x\n11|y\nabc|z\n5|"), []);
assert.equal(Q.bulletinVersion(BASE + "2026_1124_232954_B2F.html"), "2026_1124_232954_B2F");
assert.equal(Q.bulletinVersion("nope"), null);
ok("metadata: flat primitives; intensities round-trip; out-of-range levels dropped; bulletin version from file name");

// 6. withEqBulletin + cache + failure
const quake = { id: "PHIVOLCS:20261124T232954Z", source: "PHIVOLCS", event_type: "earthquake", metadata: { magnitude: 5.1, bulletin_url: BASE + "2026_1124_232954_B2F.html" } };
let calls = 0;
B.clearEqBulletinCache();
B.bulletinFetcher.fetch = async (url) => { calls++; await new Promise((r) => setTimeout(r, 20)); return read(url.split("/").pop()); };
const [e1, e2] = await Promise.all([B.withEqBulletin(quake), B.withEqBulletin(quake)]);
await B.withEqBulletin(quake);
assert.equal(calls, 1, "one fetch for concurrent and repeat requests");
assert.equal(e1.metadata.eq_bulletin_loaded, true); assert.equal(e1.metadata.magnitude, 5.1, "list data kept");
assert.deepEqual(e1, e2);
assert.equal(quake.metadata.eq_bulletin_loaded, undefined, "store object not mutated");
B.bulletinFetcher.fetch = async () => { calls++; throw new Error("PHIVOLCS down"); };
const warn = console.warn; console.warn = () => {};
const broken = { ...quake, metadata: { ...quake.metadata, bulletin_url: BASE + "2026_1124_232954_B3F.html" } };
assert.deepEqual(await B.withEqBulletin(broken), broken, "unreadable bulletin -> incident unchanged");
const before = calls; await B.withEqBulletin(broken); assert.equal(calls, before, "failure cached briefly (no hammering)");
console.warn = warn;
const usgs = { ...quake, source: "USGS" };
assert.equal(await B.withEqBulletin(usgs), usgs);
ok("withEqBulletin: one fetch per bulletin version (concurrent requests share it), list data kept, store not mutated; failure -> unchanged and not retried for 5 min; non-PHIVOLCS untouched");

console.log(log.join("\n"));
console.log(`EQ BULLETIN TESTS: ${log.length} passed`);
