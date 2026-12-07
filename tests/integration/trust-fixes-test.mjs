// Regression checks for the public-data trust fixes.
// Run: npm run test:integration -- trust-fixes-test.mjs
import assert from "node:assert/strict";

const mod = (p) => import(new URL(ROOT_URL + "/src/" + p).href);
const log = [];
const ok = (m) => log.push("PASS " + m);

// ── 1. Tsunami: the USGS flag is never turned into a tsunami status ──
{
  const feature = (id, tsunami) => ({
    id, type: "Feature",
    geometry: { coordinates: [125.5, 10.2, 20] },
    properties: { mag: 5.4, place: "fixture place", time: Date.now(), updated: Date.now(), ...(tsunami === undefined ? {} : { tsunami }) },
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ features: [feature("f0", 0), feature("f1", 1), feature("fx", undefined)] }), { headers: { "content-type": "application/json" } });
  // USGS is now only the labelled fallback (lib/ingest/usgs.ts); same rules.
  const { fetchUsgsEvents } = await mod("lib/ingest/usgs.ts");
  const events = await fetchUsgsEvents();
  assert.ok(events.every((e) => e.source === "USGS" && e.id.startsWith("USGS:")));
  globalThis.fetch = realFetch;
  const by = Object.fromEntries(events.map((e) => [e.external_id, e]));

  for (const e of events) {
    assert.ok(!/no tsunami threat/i.test(e.description), e.description);
    assert.ok(!/tsunami (advisory|warning) (may be |is )?(in effect|issued)/i.test(e.description), e.description);
    assert.ok(!("tsunami_warning" in e.metadata));
  }
  ok("no description claims 'No tsunami threat' or an advisory/warning in effect (flag 0, 1, missing)");
  assert.equal(by.f0.metadata.usgs_tsunami_flag, false);
  assert.equal(by.f1.metadata.usgs_tsunami_flag, true);
  assert.equal(by.fx.metadata.usgs_tsunami_flag, null);
  ok("USGS flag stored as usgs_tsunami_flag true/false/null; tsunami_warning removed");
  assert.match(by.f1.description, /large event in an oceanic region.*PHIVOLCS/i);
  assert.ok(!/tsunami/i.test(by.f0.description) && !/tsunami/i.test(by.fx.description));
  ok("flag=1 points to PHIVOLCS for tsunami information; flag 0/missing say nothing about tsunami");
}

// ── 2. Source panel replaces the computed confidence score ──
{
  const { sourceInfo, formatPHT } = await mod("lib/source-info.ts");
  const inc = (source, metadata = {}) => ({ id: "x", source, external_id: "x", event_type: "earthquake", title: "t", description: "", latitude: 0, longitude: 0, severity: "watch", region: "r", started_at: "", updated_at: "", metadata });

  const usgs = sourceInfo(inc("USGS", { usgs_url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd" }));
  assert.equal(usgs.publisher, "USGS"); assert.equal(usgs.agency.name, "PHIVOLCS"); assert.equal(usgs.referenceOnly, false);
  assert.equal(usgs.recordUrl, "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd");
  const phv = sourceInfo(inc("PHIVOLCS", { bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/2026_1123_002356_B1.html", usgs_url: "https://earthquake.usgs.gov/x" }));
  assert.equal(phv.publisher, "PHIVOLCS");
  assert.equal(phv.recordUrl, "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/November/2026_1123_002356_B1.html");
  ok("PHIVOLCS quakes credit PHIVOLCS and link the official bulletin; USGS fallback quakes credit USGS, link the USGS record, and point to PHIVOLCS");

  for (const bad of ["javascript:alert(1)", "http://earthquake.usgs.gov/x", "https://usgs.gov.evil.example/x", "https://evil.example/usgs.gov", "", null, 42]) {
    assert.equal(sourceInfo(inc("USGS", { usgs_url: bad })).recordUrl, null, String(bad));
  }
  for (const bad of ["javascript:alert(1)", "http://earthquake.phivolcs.dost.gov.ph/x", "https://phivolcs.dost.gov.ph.evil.example/x", "https://earthquake.usgs.gov/x"]) {
    assert.equal(sourceInfo(inc("PHIVOLCS", { bulletin_url: bad })).recordUrl, null, String(bad));
  }
  assert.equal(sourceInfo(inc("EONET", { eonet_link: "javascript:alert(1)" })).recordUrl, null);
  ok("record links from upstream data are used only when https on the expected host (javascript:, http, lookalike hosts rejected)");

  const eonet = sourceInfo(inc("EONET", { eonet_link: "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_1" }));
  assert.equal(eonet.referenceOnly, true); assert.equal(eonet.agency, null); assert.equal(eonet.publisher, "NASA_EONET");
  const pagasa = sourceInfo(inc("PAGASA"));
  assert.equal(pagasa.referenceOnly, false); assert.equal(pagasa.agency.name, "PAGASA"); assert.equal(pagasa.recordUrl, null);
  ok("NASA EONET is marked reference-only with no Philippine agency; PAGASA has no fabricated record link");

  assert.match(formatPHT("2026-11-22T00:00:00Z"), /8:00\s?AM PHT$/i);
  assert.equal(formatPHT("not a date"), "—");
  ok("times are shown as absolute Philippine time with a PHT label (UTC midnight -> 8:00 AM PHT)");
}

console.log(log.join("\n"));
console.log(`TRUST FIX TESTS: ${log.length} passed`);
