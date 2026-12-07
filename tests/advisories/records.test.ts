import { describe, expect, it } from "vitest";
import { advisoryRecords, feedOf, normaliseForHash, recordEarthquake } from "@/lib/advisories/records";
import { rainIncidents, type RainProduct } from "@/lib/ingest/pagasa-rain";
import type { Incident } from "@/types/incident";

const NOW = Date.parse("2026-12-03T06:00:00Z");
const RAIN_URL = "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd";
const warning = (hazard: string, areas = "Quezon, Rizal and Laguna"): RainProduct => ({
  kind: "warning",
  number: 4,
  office: "SLPRSD",
  weatherSystem: "Shearline",
  issuedAt: "2026-12-03T05:00:00.000Z",
  levels: [{ level: "ORANGE", areas, hazard }],
  body: [],
  advice: "The public and the DRRMOs concerned are advised to TAKE APPROPRIATE ACTIONS.",
});
const rainRecord = (hazard = "FLOODING is threatening in low lying areas.", now = NOW, areas?: string) =>
  advisoryRecords(rainIncidents("slprsd", RAIN_URL, warning(hazard, areas), now))[0];

const incident = (over: Partial<Incident> & { metadata: Record<string, unknown> }): Incident =>
  ({
    id: "X:1",
    source: "PHIVOLCS",
    external_id: "1",
    event_type: "earthquake",
    title: "t",
    description: "",
    latitude: 12,
    longitude: 122,
    severity: "watch",
    region: "",
    started_at: "2026-12-03T00:00:00.000Z",
    updated_at: "2026-12-03T00:00:00.000Z",
    ...over,
  }) as Incident;

describe("advisory records: PAGASA rainfall warning", () => {
  const r = rainRecord();

  it("one record per product, with the agency's version, time and page", () => {
    expect(r.product).toBe("rainfall_warning");
    expect(r.feed).toBe("PAGASA_RAIN");
    expect(r.product_key).toBe("PAGASA:rain-slprsd-orange");
    expect(r.version_key).toMatch(/No\. 4$/);
    expect(r.issued_at).toBe("2026-12-03T05:00:00.000Z");
    expect(r.source_url).toBe(RAIN_URL);
    expect(r.official_text).toContain("hazard: FLOODING is threatening in low lying areas.");
    expect(r.official_text).not.toMatch(/bulletin_stale|data_source/);
  });

  it("the same agency content gives the same hashes, even when DisasterPH reads it later (stale flag ignored)", () => {
    const later = rainRecord(undefined, NOW + 5 * 3_600_000);
    expect(later.source_hash).toBe(r.source_hash);
    expect(later.parsed_hash).toBe(r.parsed_hash);
  });

  it("new agency wording gives a new source_hash; whitespace and 'updated N minutes ago' do not", () => {
    expect(rainRecord("Serious FLOODING is expected in low lying areas.").source_hash).not.toBe(r.source_hash);
    expect(rainRecord("FLOODING   is threatening\n in low lying areas.").source_hash).toBe(r.source_hash);
    expect(normaliseForHash("Warning No. 4\n  Updated 5 minutes ago  ")).toBe("Warning No. 4");
  });

  it("a different reading by DisasterPH of the same text changes only parsed_hash", () => {
    // Same agency fields, different matched place data (as a parser change would give).
    const base = rainIncidents("slprsd", RAIN_URL, warning("FLOODING is threatening in low lying areas."), NOW)[0];
    const reparsed = { ...base, metadata: { ...base.metadata, warning_regions: "CALABARZON|NCR" } };
    const [a] = advisoryRecords([base]);
    const [b] = advisoryRecords([reparsed]);
    expect(b.source_hash).toBe(a.source_hash);
    expect(b.parsed_hash).not.toBe(a.parsed_hash);
  });
});

describe("advisory records: other products", () => {
  it("river basin: issue time only when the page states one", () => {
    const basin = (timeKind: string) =>
      advisoryRecords([incident({ id: "PAGASA:basin-agusan", source: "PAGASA", event_type: "flood", started_at: "2026-12-03T07:25:00.000Z", metadata: { product: "basin", basin_name: "Agusan River Basin", basin_status: "Flood Watch", time_kind: timeKind, bulletin_url: "https://www.pagasa.dost.gov.ph/flood" } })])[0];
    expect(basin("seen").issued_at).toBeNull();
    expect(basin("issued").issued_at).toBe("2026-12-03T07:25:00.000Z");
  });

  it("volcano: bulletin (date at midnight PHT, bid as version) and its advisory as a separate product", () => {
    const recs = advisoryRecords([incident({
      id: "PHIVOLCS:volcano-mvo", event_type: "volcano",
      metadata: {
        alert_level: 3, alert_status: "Intensified Unrest", bulletin_date: "2026-11-30", hazards: "Lava flows; Rockfalls",
        bulletin_url: "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15208&lang=en",
        advisory_title: "LAHAR ADVISORY FOR MAYON VOLCANO", advisory_text: "Based on the Heavy Rainfall Warning No. 3…",
        advisory_issued_at: "2026-11-30T04:00:00.000Z", advisory_url: "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15210&lang=en",
      },
    })]);
    expect(recs.map((r) => r.product)).toEqual(["volcano_bulletin", "volcano_advisory"]);
    expect(recs[0].issued_at).toBe("2026-11-29T16:00:00.000Z");
    expect(recs[0].version_key).toBe("bid 15208");
    expect(recs[1].product_key).toBe("PHIVOLCS:volcano-mvo:advisory");
    expect(recs[1].official_text).toContain("LAHAR ADVISORY FOR MAYON VOLCANO");
  });

  it("volcano without its bulletin: no issue time (not guessed)", () => {
    const [r] = advisoryRecords([incident({ id: "PHIVOLCS:volcano-kvo", event_type: "volcano", metadata: { alert_level: 2, bulletin_date: null, bulletin_url: null } })]);
    expect(r.issued_at).toBeNull();
  });

  it("only agency pages are kept as source URLs", () => {
    const [r] = advisoryRecords([incident({ id: "PHIVOLCS:tsunami-x", event_type: "tsunami", metadata: { tsunami_no: 1, tsunami_heading: "TSUNAMI ADVISORY", tsunami_url: "https://evil.example/x", bulletin_url: "https://tsunami.phivolcs.dost.gov.ph/bulletin.html" } })]);
    expect(r.source_url).toBe("https://tsunami.phivolcs.dost.gov.ph/bulletin.html");
    expect(r.version_key).toBe("No. 1");
  });

  it("NASA EONET and USGS are not advisories", () => {
    expect(feedOf(incident({ source: "EONET", event_type: "flood", metadata: {} }))).toBeNull();
    expect(advisoryRecords([incident({ source: "USGS", metadata: { magnitude: 6 } })])).toEqual([]);
  });
});

describe("earthquake bulletins recorded (computed-values.md)", () => {
  const quake = (metadata: Record<string, unknown>) => incident({ id: "PHIVOLCS:q", metadata: { bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/December/2026_1202_200701_B2.html", ...metadata } });

  it("M4.0 and above, or with reported intensities, or with damage expected", () => {
    expect(recordEarthquake(quake({ magnitude: 4.0 }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.9 }))).toBe(false);
    expect(recordEarthquake(quake({ magnitude: 3.2, eq_reported_intensities: "3|Lucena City, Quezon" }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.0, eq_expecting_damage: true }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.6, eq_instrumental_intensities: "2|Manila" }))).toBe(false);
  });

  it("version is the bulletin file; issue time from the bulletin", () => {
    const [r] = advisoryRecords([quake({ magnitude: 5.1, eq_issued_at: "2026-12-03T15:49:00.000Z" })]);
    expect(r.version_key).toBe("2026_1202_200701_B2");
    expect(r.issued_at).toBe("2026-12-03T15:49:00.000Z");
    expect(advisoryRecords([quake({ magnitude: 3.5 })])).toEqual([]);
  });
});
