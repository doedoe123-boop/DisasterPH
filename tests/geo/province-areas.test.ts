import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import provinceList from "@/data/ph-provinces.json";
import { NCR_PSGC, findProvinces } from "@/lib/geo/ph-provinces";
import { dehash, provincesOnly } from "@/lib/ingest/pagasa-rain";
import {
  PROVINCE_AREAS_URL,
  loadProvinceAreas,
  resetProvinceAreasForTests,
  type ProvinceAreas,
} from "@/lib/map-province-areas";

const shapes = JSON.parse(
  readFileSync(new URL("../../public/map/ph-provinces.geojson", import.meta.url), "utf8"),
) as ProvinceAreas;
const provinces = (provinceList as { provinces: Array<{ name: string; psgc: number; regionPsgc: number }> }).provinces;
const nameOf = new Map(shapes.features.map((f) => [f.id as number, f.properties.name]));

/** Province names whose shapes a piece of PAGASA/PHIVOLCS text covers, in order. */
function shapesFor(text: string): string[] {
  return findProvinces(text).flatMap((m) => m.psgcs.map((c) => nameOf.get(c) ?? `missing ${c}`));
}

describe("public/map/ph-provinces.geojson", () => {
  it("has exactly one shape per province in ph-provinces.json, keyed by PSGC, plus Metro Manila", () => {
    for (const p of provinces) {
      const matching = shapes.features.filter((f) => f.id === p.psgc);
      expect(matching, p.name).toHaveLength(1);
      expect(matching[0].properties).toEqual({ psgc: p.psgc, name: p.name, regionPsgc: p.regionPsgc });
    }
    const ncr = shapes.features.filter((f) => f.id === NCR_PSGC);
    expect(ncr).toHaveLength(1);
    expect(ncr[0].properties.name).toBe("Metro Manila");
    expect(shapes.features).toHaveLength(provinces.length + 1);
    expect(new Set(shapes.features.map((f) => f.id)).size).toBe(shapes.features.length);
  });

  it("has closed MultiPolygon rings inside the Philippines, and stays small", () => {
    for (const f of shapes.features) {
      expect(f.geometry.type).toBe("MultiPolygon");
      for (const polygon of f.geometry.coordinates) {
        for (const ring of polygon) {
          expect(ring.length, f.properties.name).toBeGreaterThanOrEqual(4);
          expect(ring[0]).toEqual(ring[ring.length - 1]);
          for (const [lon, lat] of ring) {
            expect(lon).toBeGreaterThan(114);
            expect(lon).toBeLessThan(127.5);
            expect(lat).toBeGreaterThan(4);
            expect(lat).toBeLessThan(21.5);
          }
        }
      }
    }
    expect(JSON.stringify(shapes).length).toBeLessThan(250 * 1024);
  });
});

describe("findProvinces -> shapes, for real PAGASA and PHIVOLCS area text", () => {
  it("PAGASA NCR PRSD Heavy Rainfall Warning No. 2 (30 Nov 2026), Yellow: towns in brackets are not provinces", () => {
    const areas =
      "Quezon(Infanta, General Nakar, Panukulan, Burdeos, Polillo, Patnanungan, Jomalig, Real, Perez, Alabat, Quezon, Calauag, Tagkawayan, Guinayangan, Gumaca, Atimonan, Plaridel, Unisan, Agdangan, Padre Burgos, Pagbilao, Tayabas, Mauban, Sampaloc, Lucban, Lucena, Sariaya, Candelaria, Pitogo, Dolores, Lopez), Rizal(Tanay, Pililla, Jala-Jala) and Laguna(Santa Maria, Mabitac, Famy, Siniloan, Pangil, Pakil, Paete, Lumban, Kalayaan, Cavinti, Pagsanjan, Majayjay, Luisiana, Magdalena, Santa Cruz, Pila, Liliw, Nagcarlan, Rizal, Victoria)";
    expect(shapesFor(provincesOnly(areas))).toEqual(["Quezon", "Rizal", "Laguna"]);
  });

  it("PAGASA SL PRSD Heavy Rainfall Warning No. 3 (30 Nov 2026), hashtag format", () => {
    expect(shapesFor(dehash("#CamarinesNorte"))).toEqual(["Camarines Norte"]);
    expect(shapesFor(dehash("#Albay, #CamarinesSur and #Catanduanes"))).toEqual(["Albay", "Camarines Sur", "Catanduanes"]);
  });

  it("PAGASA NL PRSD Rainfall Advisory No. 13 (30 Nov 2026)", () => {
    const text = dehash(
      "#Aurora(MariaAurora, Dipaculao, Baler, Dinalungan), #NuevaVizcaya(AlfonsoCastaneda), #Quirino(Nagtipunan, Maddela, Aglipay), #Isabela(SanMariano, IlaganCity) and #Cagayan(Peñablanca)",
    );
    expect(shapesFor(provincesOnly(text))).toEqual(["Aurora", "Nueva Vizcaya", "Quirino", "Isabela", "Cagayan"]);
  });

  it("Metro Manila is one shape (the NCR districts); Quezon City alone shades nothing", () => {
    const text = "Light to moderate with occasional heavy rains affecting Metro Manila, Cavite, Bulacan";
    expect(findProvinces(text).find((m) => m.province === "Metro Manila")?.psgcs).toEqual([NCR_PSGC]);
    expect(shapesFor(text)).toEqual(["Metro Manila", "Cavite", "Bulacan"]);
    expect(findProvinces("Quezon City").map((m) => m.psgcs)).toEqual([[]]);
  });

  it("Samar vs Northern Samar (PAGASA wind-signal style)", () => {
    expect(shapesFor("Northern Samar, the northern portion of Samar (Calbayog City)")).toEqual(["Northern Samar", "Samar"]);
    expect(shapesFor("Eastern Samar")).toEqual(["Eastern Samar"]);
  });

  it("Cotabato, North Cotabato and South Cotabato", () => {
    expect(shapesFor("North Cotabato")).toEqual(["Cotabato"]);
    expect(shapesFor("South Cotabato and Cotabato")).toEqual(["South Cotabato", "Cotabato"]);
  });

  it("Davao de Oro and its old name Compostela Valley; Davao City alone shades nothing", () => {
    expect(shapesFor("Davao de Oro")).toEqual(["Davao de Oro"]);
    expect(shapesFor("Compostela Valley")).toEqual(["Davao de Oro"]);
    expect(findProvinces("Davao City").map((m) => m.psgcs)).toEqual([[]]);
  });

  it("Maguindanao means both new provinces; a named one means only that one", () => {
    expect(shapesFor("Maguindanao")).toEqual(["Maguindanao del Norte", "Maguindanao del Sur"]);
    expect(shapesFor("Maguindanao del Sur")).toEqual(["Maguindanao del Sur"]);
  });

  it("island names map to their province (PAGASA wind signals)", () => {
    expect(shapesFor("Batanes and the northeastern portion of Babuyan Islands")).toEqual(["Batanes", "Cagayan"]);
    expect(shapesFor("Polillo Islands")).toEqual(["Quezon"]);
    expect(shapesFor("Mt. Province")).toEqual(["Mountain Province"]);
  });

  it("PHIVOLCS Tsunami Information (14 Jul 2026) coastal areas", () => {
    expect(shapesFor("Sarangani\nDavao Occidental\nCITY OF GENERAL SANTOS")).toEqual(["Sarangani", "Davao Occidental", "South Cotabato"]);
  });
});

describe("loadProvinceAreas", () => {
  const ok = () => new Response(JSON.stringify(shapes), { status: 200 });

  it("fetches the shapes once, only when asked", async () => {
    resetProvinceAreasForTests();
    const fetcher = vi.fn(async () => ok());
    const [a, b] = await Promise.all([loadProvinceAreas(fetcher), loadProvinceAreas(fetcher)]);
    expect(a).toBe(b);
    expect(a.features).toHaveLength(shapes.features.length);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(PROVINCE_AREAS_URL);
  });

  it("tries again after a failure", async () => {
    resetProvinceAreasForTests();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(ok());
    await expect(loadProvinceAreas(fetcher)).rejects.toThrow(/HTTP 503/);
    await expect(loadProvinceAreas(fetcher)).resolves.toHaveProperty("type", "FeatureCollection");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
