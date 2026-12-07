import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { basinExternalId, rainIncidents, rainProductKeys, type RainProduct } from "@/lib/ingest/pagasa-rain";
import { parseTsunamiBulletin, parseTsunamiList, tsunamiExternalId, tsunamiSeenKeys, type TsunamiInfo } from "@/lib/ingest/phivolcs-tsunami";

const fixture = (name: string) => readFileSync(new URL(`../integration/fixtures/${name}`, import.meta.url), "utf8");

// "Seen" product keys: what the agency page still shows, also when DisasterPH
// does not display it. Advisory records end a product only when it is not seen.

describe("rainfall: every product on a PRSD page counts as seen", () => {
  const product = (over: Partial<RainProduct>): RainProduct => ({
    kind: "warning", number: 4, office: "SLPRSD", weatherSystem: "Shearline", issuedAt: "2026-12-01T05:00:00.000Z",
    levels: [{ level: "RED", areas: "Camarines Norte", hazard: "x" }, { level: "ORANGE", areas: "Nowhere Province", hazard: "y" }],
    body: [], advice: "z", ...over,
  });

  it("each warning level, also when DisasterPH hides it (older than 24 hours, or no province matched)", () => {
    const p = product({});
    const keys = rainProductKeys("slprsd", p);
    expect(keys).toEqual(["PAGASA:rain-slprsd-red", "PAGASA:rain-slprsd-orange"]);
    // Two days after issue DisasterPH shows nothing, but the page still has the warning.
    expect(rainIncidents("slprsd", "https://www.pagasa.dost.gov.ph/x", p, Date.parse("2026-12-03T06:00:00Z"))).toEqual([]);
  });

  it("an advisory (or a warning without levels) is one product", () => {
    expect(rainProductKeys("nlprsd", product({ kind: "advisory", levels: [] }))).toEqual(["PAGASA:rain-nlprsd-advisory"]);
  });

  it("keys match the incidents DisasterPH shows", () => {
    const p = product({ issuedAt: new Date().toISOString(), levels: [{ level: "RED", areas: "Camarines Norte", hazard: "x" }] });
    const [shown] = rainIncidents("slprsd", "https://www.pagasa.dost.gov.ph/x", p, Date.now());
    expect(rainProductKeys("slprsd", p)).toContain(shown.id);
    expect(basinExternalId("Agusan")).toBe("basin-agusan");
  });
});

describe("tsunami: every listed earthquake counts as seen until PHIVOLCS says the threat is over", () => {
  const list = parseTsunamiList(fixture("phivolcs-tsunami/list-2026-11-27.html"));
  const info = (time: string, file: string | null, newerPdf: TsunamiInfo["newerPdf"] = null) =>
    ({ quakeTime: time, lat: 0, lon: 0, magnitude: 6, place: "x", bulletin: file ? parseTsunamiBulletin(fixture(`phivolcs-tsunami/${file}`)) : null, bulletinUrl: null, newerPdf }) as TsunamiInfo;

  it("all listed earthquakes, including those older than DisasterPH's 7-day read", () => {
    expect(list.length).toBeGreaterThan(1);
    expect(tsunamiSeenKeys(list, [])).toEqual(list.map((e) => `PHIVOLCS:${tsunamiExternalId(e.time)}`));
  });

  it("not one whose latest bulletin says no threat; still seen if a newer PDF-only bulletin exists, or the bulletin is a warning", () => {
    const [first, second] = list;
    const keys = tsunamiSeenKeys(list, [info(first.time, "2026-11-23-none-no1.html"), info(second.time, "2026-06-08-warning-no1.html")]);
    expect(keys).not.toContain(`PHIVOLCS:${tsunamiExternalId(first.time)}`);
    expect(keys).toContain(`PHIVOLCS:${tsunamiExternalId(second.time)}`);
    const withPdf = tsunamiSeenKeys(list, [info(first.time, "2026-11-23-none-no1.html", { number: 2, url: "https://tsunami.phivolcs.dost.gov.ph/x.pdf" })]);
    expect(withPdf).toContain(`PHIVOLCS:${tsunamiExternalId(first.time)}`);
  });
});
