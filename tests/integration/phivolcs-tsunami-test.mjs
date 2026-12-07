// PHIVOLCS Tsunami Information: list, bulletins (real pages), events, matching to earthquakes.
// Run: npm run test:integration -- phivolcs-tsunami-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const fx = (name) => readFileSync(new URL("./fixtures/phivolcs-tsunami/" + name, import.meta.url), "utf8");
const log = []; const ok = (m) => log.push("PASS " + m);
const T = await mod("lib/ingest/phivolcs-tsunami.ts");

// 1. The list
const list = T.parseTsunamiList(fx("list-2026-11-27.html"));
assert.ok(list.length > 50);
assert.deepEqual(
  { time: list[0].time, lat: list[0].lat, lon: list[0].lon, mag: list[0].magnitude, place: list[0].place, b: list[0].bulletins.map((b) => [b.number, b.pdf]) },
  { time: "2026-11-23T02:41:00.000Z", lat: -13.5, lon: 172.3, mag: 6.5, place: "In The Vanuatu Islands Region", b: [[1, false]] },
);
const jul14 = list.find((e) => e.time === "2026-07-14T15:49:00.000Z");
assert.deepEqual(jul14.bulletins.map((b) => [b.number, b.pdf]), [[2, true], [1, false]], "newest first; No. 2 is a PDF");
assert.match(jul14.bulletins[0].url, /^https:\/\/tsunami\.phivolcs\.dost\.gov\.ph\/Tsunami_Information\/.+\.pdf$/);
const panama = list.find((e) => e.place === "Panama" && e.magnitude === 6.9);
assert.equal(panama.lon, -81.4, "west longitude negative");
assert.throws(() => T.parseTsunamiList("<html>changed</html>"));
ok(`list: ${list.length} evaluated earthquakes, newest first; times in Philippine time; S/W coordinates negative; bulletin numbers and PDFs read from the links; a changed page throws`);

// 2. Bulletins: none, advisory, warning
const none = T.parseTsunamiBulletin(fx("2026-11-23-none-no1.html"));
assert.equal(none.heading, "NO TSUNAMI THREAT");
assert.equal(none.kind, "none");
assert.equal(none.issuedAt, "2026-11-23T02:55:50.000Z");
assert.match(none.evaluation.join(" "), /^No destructive tsunami threat exists based on available data\. This is for information purposes only and there is no tsunami threat to the Philippines from this earthquake\.$/);
assert.deepEqual(none.action, ["No action required."]);
assert.deepEqual(none.areas, []);

const adv = T.parseTsunamiBulletin(fx("2026-07-14-advisory-no1.html"));
assert.equal(adv.heading, "ADVISORY: MINOR SEA-LEVEL DISTURBANCE");
assert.equal(adv.kind, "advisory");
assert.deepEqual(adv.areas, ["Sarangani", "Davao Occidental", "CITY OF GENERAL SANTOS"]);
assert.equal(adv.arrivalFrom, "11:49 PM, 14 Jul 2026");
assert.equal(adv.arrivalTo, "12:09 AM, 15 Jul 2026");
assert.match(adv.action[0], /^The concerned public is advised to be on alert for unusual waves\. People are advised to STAY AWAY FROM THE BEACH AND NOT TO GO TO THE COAST of the following provinces until the cancellation of this advisory:$/);
assert.ok(adv.action.includes("No evacuation order is in effect."));

const warn = T.parseTsunamiBulletin(fx("2026-06-08-warning-no1.html"));
assert.equal(warn.heading, "TSUNAMI WARNING");
assert.equal(warn.kind, "warning");
assert.equal(warn.number, 1);
assert.equal(warn.magnitude, 7);
assert.equal(warn.place, "Offshore Sarangani");
assert.deepEqual(warn.areas, ["Sarangani", "Davao Occidental", "Tawi-tawi", "Sulu", "Basilan", "Zamboanga Del Sur", "Zamboanga Sibugay", "Sultan Kudarat", "South Cotabato"]);
assert.match(warn.action[0], /STRONGLY ADVISED TO IMMEDIATELY EVACUATE to higher grounds or move farther inland\.$/);
assert.equal(warn.arrivalFrom, "07:37 AM, 08 Jun 2026");
assert.equal(warn.issuedAt, "2026-06-07T23:47:59.000Z");
assert.throws(() => T.parseTsunamiBulletin("<html>no bulletin</html>"));
ok(`bulletins: "${none.heading}" (no areas, "No action required."), "${adv.heading}" (3 areas incl. CITY OF GENERAL SANTOS, arrival window, "No evacuation order is in effect."), "${warn.heading}" (9 provinces, "STRONGLY ADVISED TO IMMEDIATELY EVACUATE"); wording verbatim`);

// 3. Events: warnings and advisories only, 24 h, newer PDF flagged
const info = (b, extra = {}) => ({ quakeTime: b.quakeTime, lat: 6, lon: 125.2, magnitude: b.magnitude, place: b.place, bulletin: b, bulletinUrl: "https://tsunami.phivolcs.dost.gov.ph/x.html", newerPdf: null, ...extra });
const issued = Date.parse(warn.issuedAt);
const ev = T.tsunamiIncidents([info(warn), info(none), info(adv, { newerPdf: { number: 2, url: "https://tsunami.phivolcs.dost.gov.ph/y.pdf" } })], issued + 3_600_000);
const w = ev.find((e) => e.metadata.tsunami_kind === "warning");
assert.equal(ev.filter((e) => e.metadata.tsunami_kind === "none").length, 0, "no event for 'no tsunami threat'");
assert.equal(w.event_type, "tsunami");
assert.equal(w.severity, "critical");
assert.equal(w.title, "Tsunami Warning · Sarangani, Davao Occidental, Tawi-tawi and 6 more");
assert.deepEqual(w.metadata.warning_regions.split("|").sort(), ["BARMM", "Davao Region", "SOCCSKSARGEN", "Zamboanga Peninsula"]);
assert.equal(w.metadata.location_approx, true);
const a = T.tsunamiIncidents([info(adv, { newerPdf: { number: 2, url: "https://tsunami.phivolcs.dost.gov.ph/y.pdf" } })], Date.parse(adv.issuedAt) + 3_600_000)[0];
assert.equal(a.severity, "warning");
assert.equal(a.metadata.newer_pdf_no, 2);
assert.match(a.metadata.warning_provinces, /South Cotabato/, "City of General Santos -> South Cotabato");
assert.deepEqual(T.tsunamiIncidents([info(warn)], issued + 25 * 3_600_000), [], "gone after 24 h");
ok("events: Tsunami Warning Critical, Advisory Warning; none for 'no tsunami threat'; regions from the listed provinces; a newer PDF bulletin is flagged; shown for 24 h after issue");

// 4. Matching a bulletin to an earthquake in the list
const quake = { id: "q", event_type: "earthquake", started_at: "2026-06-07T23:38:30Z", updated_at: "2026-06-07T23:38:30Z", latitude: 5.9, longitude: 125.1, metadata: {} };
const infos = [info(warn, { lat: 5.57, lon: 124.98, quakeTime: "2026-06-07T23:37:00.000Z" }), info(none, { lat: -13.5, lon: 172.3 })];
assert.equal(T.tsunamiForQuake(quake, infos).bulletin.heading, "TSUNAMI WARNING");
assert.equal(T.tsunamiForQuake({ ...quake, started_at: "2026-06-08T01:00:00Z" }, infos), null, "too far in time");
assert.equal(T.tsunamiForQuake({ ...quake, latitude: 14.6, longitude: 121 }, infos), null, "too far away");
const meta = T.tsunamiMetadata(infos[0]);
assert.equal(meta.tsunami_heading, "TSUNAMI WARNING");
assert.equal(meta.tsunami_no, 1);
ok("matching: a listed bulletin goes with the earthquake within 10 minutes and 150 km (PHIVOLCS revises locations); otherwise none");

// 5. Time parsing
assert.equal(T.parsePst("08 Jun 2026 - 07:47:59 AM"), "2026-06-07T23:47:59.000Z");
assert.equal(T.parsePst("12:09 AM, 15 Jul 2026"), "2026-07-14T16:09:00.000Z");
assert.equal(T.parsePst("not a time"), null);
ok("times: both PHIVOLCS formats, Philippine time");

console.log(log.join("\n"));
console.log(`PHIVOLCS TSUNAMI TESTS: ${log.length} passed`);
