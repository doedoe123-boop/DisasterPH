import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { advisoryRecords, agencyUrl, cleanText, feedOf, normaliseForHash, productKeys, recordEarthquake } from "@/lib/advisories/records";
import { rainIncidents, type RainProduct } from "@/lib/ingest/pagasa-rain";
import { parseTsunamiBulletin, tsunamiIncidents, type TsunamiInfo } from "@/lib/ingest/phivolcs-tsunami";
import type { Incident } from "@/types/incident";

const fixture = (name: string) => readFileSync(new URL(`../integration/fixtures/${name}`, import.meta.url), "utf8");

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
const rainRecord = (hazard = "FLOODING is threatening in low lying areas.", now = NOW) =>
  advisoryRecords(rainIncidents("slprsd", RAIN_URL, warning(hazard), now))[0];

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

describe("advisory records: PAGASA rainfall warning (parser output)", () => {
  const r = rainRecord();

  it("one record per product: version from the PRSD page, agency issue time and page", () => {
    expect(r.product).toBe("rainfall_warning");
    expect(r.feed).toBe("PAGASA_RAIN");
    expect(r.product_key).toBe("PAGASA:rain-slprsd-orange");
    expect(r.version_key).toBe("slprsd No. 4");
    expect(r.issued_at).toBe("2026-12-03T05:00:00.000Z");
    expect(r.source_url).toBe(RAIN_URL);
    expect(r.official_text).toContain("hazard: FLOODING is threatening in low lying areas.");
    expect(r.official_text).not.toMatch(/bulletin_stale|data_source|office:/);
  });

  it("the same agency content gives the same hashes when read later (stale flag ignored)", () => {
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
    const base = rainIncidents("slprsd", RAIN_URL, warning("FLOODING is threatening in low lying areas."), NOW)[0];
    const reparsed = { ...base, metadata: { ...base.metadata, warning_regions: "CALABARZON|NCR" } };
    const [a] = advisoryRecords([base]);
    const [b] = advisoryRecords([reparsed]);
    expect(b.source_hash).toBe(a.source_hash);
    expect(b.parsed_hash).not.toBe(a.parsed_hash);
  });
});

describe("advisory records: PHIVOLCS tsunami (saved bulletin, parser output)", () => {
  const bulletin = parseTsunamiBulletin(fixture("phivolcs-tsunami/2026-06-08-warning-no1.html"));
  const info: TsunamiInfo = {
    quakeTime: "2026-06-07T23:40:00.000Z", lat: 5.5, lon: 125.4, magnitude: 7, place: "Offshore Sarangani",
    bulletin, bulletinUrl: "https://tsunami.phivolcs.dost.gov.ph/bulletin/2026_0608_074000_no1.html", newerPdf: null,
  } as TsunamiInfo;
  const incidents = tsunamiIncidents([info], Date.parse(bulletin.issuedAt!) + 3_600_000);
  const [r] = advisoryRecords(incidents);

  it("issue time, evaluation, action and arrival window as PHIVOLCS published them", () => {
    expect(r.product).toBe("tsunami_info");
    expect(r.issued_at).toBe("2026-06-07T23:47:59.000Z");
    expect(r.version_key).toBe("No. 1");
    expect(r.official_text).toContain("tsunami_heading: TSUNAMI WARNING");
    expect(r.official_text).toMatch(/evaluation: \S/);
    expect(r.official_text).toContain("STRONGLY ADVISED TO IMMEDIATELY EVACUATE");
    expect(r.official_text).toContain("arrival_from: 07:37 AM, 08 Jun 2026");
    expect(r.source_url).toBe(info.bulletinUrl);
  });
});

describe("advisory records: other products", () => {
  const basin = (timeKind: string) =>
    advisoryRecords([incident({ id: "PAGASA:basin-agusan", source: "PAGASA", event_type: "flood", started_at: "2026-12-03T07:25:00.000Z", metadata: { product: "basin", basin_name: "Agusan River Basin", basin_status: "Flood Watch", time_kind: timeKind, forecast_water: "Water level is expected to rise.", bulletin_url: "https://www.pagasa.dost.gov.ph/flood" } })]);

  it("river basin: status always; the basin page's forecast only when the page states its issue time", () => {
    expect(basin("seen").map((r) => r.product)).toEqual(["basin_status"]);
    const both = basin("issued");
    expect(both.map((r) => r.product)).toEqual(["basin_status", "basin_bulletin"]);
    expect(both[0].issued_at).toBeNull();
    expect(both[0].official_text).not.toContain("forecast");
    expect(both[1].issued_at).toBe("2026-12-03T07:25:00.000Z");
    expect(both[1].official_text).toContain("forecast_water: Water level is expected to rise.");
  });

  const volcano = (meta: Record<string, unknown>) => incident({
    id: "PHIVOLCS:volcano-mvo", event_type: "volcano",
    metadata: {
      alert_level: 3, bulletin_level: 3, alert_status: "Intensified Unrest", bulletin_date: "2026-11-30", province: "Albay",
      hazards: "Lava flows\nRockfalls", parameters_text: "Seismicity: 12 volcanic earthquakes\nRockfall events: 85",
      bulletin_url: "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15208&lang=en",
      advisory_title: "LAHAR ADVISORY FOR MAYON VOLCANO", advisory_text: "Based on the Heavy Rainfall Warning No. 3…",
      advisory_issued_at: "2026-11-30T04:00:00.000Z", advisory_url: "https://wovodat.phivolcs.dost.gov.ph/bulletin/activity-mvo?bid=15210&lang=en",
      ...meta,
    },
  });

  it("volcano: the bulletin (bid as version, all parameter rows, no guessed time) and its advisory as its own product", () => {
    const recs = advisoryRecords([volcano({})]);
    expect(recs.map((r) => r.product)).toEqual(["volcano_bulletin", "volcano_advisory"]);
    expect(recs[0].issued_at).toBeNull();
    expect(recs[0].version_key).toBe("bid 15208");
    expect(recs[0].official_text).toContain("Rockfall events: 85");
    expect(recs[0].official_text).toContain("bulletin_date: 2026-11-30");
    expect(recs[1].product_key).toBe("PHIVOLCS:volcano-mvo:advisory:bid 15210");
    expect(recs[1].version_key).toBe("bid 15210");
  });

  it("volcano: no bulletin record when the level shown is not the bulletin's own", () => {
    const recs = advisoryRecords([volcano({ alert_level: 3, bulletin_level: 2 })]);
    expect(recs.map((r) => r.product)).toEqual(["volcano_advisory"]);
    expect(productKeys(volcano({ alert_level: 3, bulletin_level: 2 }))).toContain("PHIVOLCS:volcano-mvo");
  });

  it("only canonical https agency URLs are kept", () => {
    expect(agencyUrl("https://evil.example/x", "https://tsunami.phivolcs.dost.gov.ph/a.html")).toBe("https://tsunami.phivolcs.dost.gov.ph/a.html");
    expect(agencyUrl("https://pagasa.dost.gov.ph.evil.com/x")).toBeNull();
    expect(agencyUrl("https://user@www.pagasa.dost.gov.ph/x")).toBeNull();
    expect(agencyUrl("https://www.pagasa.dost.gov.ph:8443/x")).toBeNull();
    expect(agencyUrl("http://www.pagasa.dost.gov.ph/x")).toBeNull();
    expect(agencyUrl("HTTPS://WWW.PAGASA.DOST.GOV.PH/x")).toBe("https://www.pagasa.dost.gov.ph/x");
  });

  it("NASA EONET and USGS are not advisories", () => {
    expect(feedOf(incident({ source: "EONET", event_type: "flood", metadata: {} }))).toBeNull();
    expect(advisoryRecords([incident({ source: "USGS", metadata: { magnitude: 6, eq_bulletin_loaded: true } })])).toEqual([]);
  });
});

describe("text the database could not store is cleaned", () => {
  it("NUL removed, broken surrogates repaired, long keys bounded", () => {
    expect(cleanText("a\u0000b")).toBe("ab");
    expect(cleanText("x\uD83D")).toBe("x�");
    expect(cleanText("😀😀", 3)).toBe("😀�");
    const long = "T".repeat(300);
    const [r] = advisoryRecords([incident({ id: `PAGASA:tc-${long}`, source: "PAGASA", event_type: "typhoon", metadata: { headline: "Remarks\u0000 here", bulletin_no: 1 } })]);
    expect(r.product_key.length).toBeLessThanOrEqual(200);
    expect(r.official_text).not.toContain("\u0000");
  });
});

describe("earthquake bulletins recorded (computed-values.md)", () => {
  const quake = (metadata: Record<string, unknown>) => incident({ id: "PHIVOLCS:q", metadata: { eq_bulletin_loaded: true, bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/December/2026_1202_200701_B2.html", ...metadata } });

  it("M4.0 and above, or with reported intensities, or with damage expected", () => {
    expect(recordEarthquake(quake({ magnitude: 4.0 }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.9 }))).toBe(false);
    expect(recordEarthquake(quake({ magnitude: 3.2, eq_reported_intensities: "3|Lucena City, Quezon" }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.0, eq_expecting_damage: true }))).toBe(true);
    expect(recordEarthquake(quake({ magnitude: 3.6, eq_instrumental_intensities: "2|Manila" }))).toBe(false);
  });

  it("only once the bulletin was read; version is the bulletin file, issue time from the bulletin", () => {
    const [r] = advisoryRecords([quake({ magnitude: 5.1, eq_issued_at: "2026-12-03T15:49:00.000Z" })]);
    expect(r.version_key).toBe("2026_1202_200701_B2");
    expect(r.issued_at).toBe("2026-12-03T15:49:00.000Z");
    expect(advisoryRecords([quake({ magnitude: 5.1, eq_bulletin_loaded: false })])).toEqual([]);
    expect(advisoryRecords([quake({ magnitude: 3.5 })])).toEqual([]);
  });
});
