import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findProvinces } from "@/lib/geo/ph-provinces";
import { rainIncidents, type RainProduct } from "@/lib/ingest/pagasa-rain";
import { RAIN_AREA_COLORS, areaCollection, rainAreas } from "@/lib/map-area-layers";
import { eventCollections } from "@/lib/map-event-layers";
import type { ProvinceAreas } from "@/lib/map-province-areas";
import type { Incident, SourceStatus } from "@/types/incident";

const shapes = JSON.parse(
  readFileSync(new URL("../../public/map/ph-provinces.geojson", import.meta.url), "utf8"),
) as ProvinceAreas;
const psgc = (name: string) => findProvinces(name)[0].psgcs[0];

const NOW = Date.parse("2026-11-30T04:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const rainSource = (lastSuccessMinAgo: number | null): SourceStatus[] => [
  {
    source: "PAGASA_RAIN",
    status: lastSuccessMinAgo === null ? "unavailable" : "healthy",
    last_fetch_at: ago(1),
    last_success_at: lastSuccessMinAgo === null ? null : ago(lastSuccessMinAgo),
    latency_ms: 300,
    notes: "",
  },
];

// PAGASA SL PRSD Heavy Rainfall Warning No. 3, 30 Nov 2026 11:00 AM (fixture, as parsed by pagasa-rain.ts).
const slWarning: RainProduct = {
  kind: "warning",
  number: 3,
  office: "SLPRSD",
  weatherSystem: "Shearline / Easterlies",
  issuedAt: "2026-11-30T03:00:00.000Z",
  levels: [
    { level: "RED", areas: "Camarines Norte", hazard: "Severe FLOODING in flood prone areas." },
    { level: "ORANGE", areas: "Albay, Camarines Sur and Catanduanes", hazard: "FLOODING is threatening in low lying areas." },
  ],
  body: ["Meanwhile, Moderate to occasionally heavy rains are expected over Northern Samar and Marinduque within the next 2 to 3 hours."],
  advice: "The public and the Disaster Risk Reduction and Management Offices concerned are advised to MONITOR the weather condition.",
};
const sl = rainIncidents("slprsd", "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd", slWarning, NOW);

describe("rainfall warning incidents carry their province shapes", () => {
  it("province_psgcs lists exactly the provinces each level names (not the 'Meanwhile' lines)", () => {
    const red = sl.find((i) => i.metadata.warning_level === "Red")!;
    const orange = sl.find((i) => i.metadata.warning_level === "Orange")!;
    expect(red.metadata.province_psgcs).toBe(String(psgc("Camarines Norte")));
    expect(String(orange.metadata.province_psgcs).split(",").map(Number)).toEqual(
      ["Albay", "Camarines Sur", "Catanduanes"].map(psgc),
    );
  });
});

describe("rainAreas", () => {
  it("a Red warning over three provinces shades exactly those three, red", () => {
    const red: Incident = {
      ...sl[0],
      id: "PAGASA:rain-test-red",
      metadata: { ...sl[0].metadata, warning_level: "Red", province_psgcs: ["Albay", "Sorsogon", "Masbate"].map(psgc).join(",") },
    };
    const areas = rainAreas([red], rainSource(2), NOW);
    expect(areas.map((a) => a.psgc).sort()).toEqual(["Albay", "Sorsogon", "Masbate"].map(psgc).sort());
    expect(areas.every((a) => a.level === "Red" && !a.stale)).toBe(true);
    const fc = areaCollection(areas, shapes);
    expect(fc.features).toHaveLength(3);
    expect(fc.features.every((f) => f.properties?.color === RAIN_AREA_COLORS.Red)).toBe(true);
    expect(fc.features.map((f) => f.properties?.name).sort()).toEqual(["Albay", "Masbate", "Sorsogon"]);
  });

  it("the highest level wins when two warnings name the same province", () => {
    const orange = sl.find((i) => i.metadata.warning_level === "Orange")!;
    const redAlbay: Incident = { ...orange, id: "PAGASA:rain-other-red", metadata: { ...orange.metadata, warning_level: "Red", province_psgcs: String(psgc("Albay")) } };
    for (const order of [[orange, redAlbay], [redAlbay, orange]]) {
      const albay = rainAreas(order, rainSource(2), NOW).find((a) => a.psgc === psgc("Albay"))!;
      expect(albay.level).toBe("Red");
      expect(albay.incidentId).toBe("PAGASA:rain-other-red");
    }
    const catanduanes = rainAreas([orange, redAlbay], rainSource(2), NOW).find((a) => a.psgc === psgc("Catanduanes"))!;
    expect(catanduanes.level).toBe("Orange");
  });

  it("is 'last known' (stale) unless PAGASA's rainfall pages were read in the last 15 minutes", () => {
    expect(rainAreas(sl, rainSource(14), NOW).every((a) => !a.stale)).toBe(true);
    expect(rainAreas(sl, rainSource(16), NOW).every((a) => a.stale)).toBe(true);
    expect(rainAreas(sl, rainSource(120), NOW).every((a) => a.stale)).toBe(true);
    expect(rainAreas(sl, rainSource(null), NOW).every((a) => a.stale)).toBe(true);
    expect(rainAreas(sl, [], NOW).every((a) => a.stale)).toBe(true);
    const fc = areaCollection(rainAreas(sl, rainSource(120), NOW), shapes);
    expect(fc.features.every((f) => f.properties?.stale === true)).toBe(true);
  });

  it("a warning whose text matched no province has no area, and its marker still shows", () => {
    const nowhere: Incident = { ...sl[0], id: "PAGASA:rain-nowhere", metadata: { ...sl[0].metadata, province_psgcs: "" } };
    expect(rainAreas([nowhere], rainSource(2), NOW)).toEqual([]);
    expect(areaCollection([], shapes).features).toEqual([]);
    const pins = eventCollections([nowhere], NOW).statuses.features.map((f) => f.properties?.id);
    expect(pins).toContain("PAGASA:rain-nowhere");
  });

  it("shades only Heavy Rainfall Warnings (not advisories, basins or other sources)", () => {
    const advisory: Incident = { ...sl[0], id: "x1", metadata: { ...sl[0].metadata, product: "rainfall_advisory" } };
    const basin: Incident = { ...sl[0], id: "x2", metadata: { ...sl[0].metadata, product: "basin" } };
    const eonet: Incident = { ...sl[0], id: "x3", source: "EONET" };
    expect(rainAreas([advisory, basin, eonet], rainSource(2), NOW)).toEqual([]);
  });

  it("ignores codes with no shape and malformed codes", () => {
    const odd: Incident = { ...sl[0], id: "x4", metadata: { ...sl[0].metadata, province_psgcs: `999,abc,,${psgc("Albay")}` } };
    const fc = areaCollection(rainAreas([odd], rainSource(2), NOW), shapes);
    expect(fc.features.map((f) => f.properties?.name)).toEqual(["Albay"]);
    expect(areaCollection(rainAreas([odd], rainSource(2), NOW), null).features).toEqual([]);
  });
});
