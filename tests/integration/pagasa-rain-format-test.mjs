// PAGASA regional rainfall pages as published on 30 Nov 2026: two formats side by side.
// - NCR PRSD: "Issued at: 11:00 AM, 30 November 2026", "YELLOW WARNING LEVEL: Quezon(towns...)"
// - SL PRSD:  "Issued at 11:00 AM 30 November 2026", "Red Warning: #CamarinesNorte", a Thunderstorm Watch in the same tab
// - NL PRSD:  Rainfall Advisory with hashtag places ("#NuevaVizcaya(AlfonsoCastaneda)")
// Run: npm run test:integration -- pagasa-rain-format-test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const R = await import(new URL(ROOT_URL + "/src/lib/ingest/pagasa-rain.ts").href);
const page = (k) => readFileSync(new URL(`./fixtures/pagasa-rain-2026-11-30/${k}.html`, import.meta.url), "utf8");
const log = [];
const ok = (m) => log.push("PASS " + m);
const at = (p) => Date.parse(p.product.issuedAt) + 600_000;

{
  const p = R.parseRegionalRain(page("slprsd"));
  assert.equal(p.state, "active");
  assert.equal(p.product.issuedAt, "2026-11-30T03:00:00.000Z");
  assert.deepEqual(p.product.levels.map((l) => [l.level, l.areas]), [["RED", "Camarines Norte"], ["ORANGE", "Albay, Camarines Sur and Catanduanes"]]);
  assert.ok(!p.product.body.some((l) => /Thunderstorm/i.test(l)), "thunderstorm watch leaked into the rainfall bulletin");
  const ev = R.rainIncidents("slprsd", "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd", p.product, at(p));
  assert.deepEqual(ev.map((e) => [e.severity, e.title]), [
    ["critical", "Heavy Rainfall Warning (Red) · Camarines Norte"],
    ["warning", "Heavy Rainfall Warning (Orange) · Albay, Camarines Sur and Catanduanes"],
  ]);
  assert.equal(ev[0].region, "Bicol Region");
  ok("SL PRSD (\"Issued at\" without colon, \"Red Warning: #CamarinesNorte\"): Red for Camarines Norte and Orange for Albay, Camarines Sur, Catanduanes; thunderstorm watch kept out");
}
{
  const p = R.parseRegionalRain(page("ncrprsd"));
  const ev = R.rainIncidents("ncrprsd", "https://x", p.product, at(p));
  assert.equal(ev.length, 1);
  assert.equal(ev[0].title, "Heavy Rainfall Warning (Yellow) · Quezon, Rizal and Laguna");
  assert.equal(ev[0].metadata.level_provinces, "Quezon, Rizal and Laguna");
  assert.match(ev[0].metadata.level_areas, /^Quezon\(Infanta, General Nakar,/);
  assert.ok(ev[0].title.length < 70);
  ok("NCR PRSD: title and heading name the provinces (Quezon, Rizal and Laguna); PAGASA's full town list kept in level_areas");
}
{
  const p = R.parseRegionalRain(page("nlprsd"));
  assert.equal(p.product.kind, "advisory");
  assert.equal(p.product.issuedAt, "2026-11-30T03:00:00.000Z");
  assert.ok(p.product.body[0].includes("Nueva Vizcaya(Alfonso Castaneda)"), p.product.body[0]);
  assert.ok(!p.product.body.some((l) => /^As of today, there is no/i.test(l)));
  const ev = R.rainIncidents("nlprsd", "https://x", p.product, at(p));
  assert.equal(ev.length, 1);
  assert.equal(ev[0].title, "Rainfall Advisory · Aurora, Nueva Vizcaya, Quirino and 2 more");
  assert.deepEqual(ev[0].metadata.warning_provinces.split("|"), ["Aurora", "Nueva Vizcaya", "Quirino", "Isabela", "Cagayan"]);
  ok("NL PRSD advisory with hashtag places: read as Aurora, Nueva Vizcaya, Quirino, Isabela, Cagayan; \"As of today, there is no ...\" lines dropped");
}
{
  assert.equal(R.dehash("#Isabela(SanMariano, IlaganCity) and #Cagayan(Peñablanca)"), "Isabela(San Mariano, Ilagan City) and Cagayan(Peñablanca)");
  assert.equal(R.dehash("Quezon(General Nakar, McKinley)"), "Quezon(General Nakar, McKinley)"); // no hashtag: unchanged
  assert.equal(R.provincesOnly("Quezon(Infanta, Real), Rizal(Tanay) and Laguna(Pila)"), "Quezon, Rizal and Laguna");
  assert.equal(R.shortAreaList("Albay, Camarines Sur and Catanduanes"), "Albay, Camarines Sur and Catanduanes");
  assert.equal(R.shortAreaList("A, B, C, D and E"), "A, B, C and 2 more");
  ok("helpers: hashtags split only where present; provinces without towns; at most three names in titles");
}

console.log(log.join("\n"));
console.log(`${log.length} PASS`);
