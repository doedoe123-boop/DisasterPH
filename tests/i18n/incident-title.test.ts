import { describe, expect, it } from "vitest";
import { eventTimeFull, eventTimeWithAge } from "@/lib/event-time";
import { incidentTitle } from "@/lib/incident-title";
import { formatDateTime } from "@/lib/incidents";
import { rainIncidents, type RainProduct } from "@/lib/ingest/pagasa-rain";
import type { Incident } from "@/types/incident";

const NOW = Date.parse("2026-12-03T06:00:00Z");
const URL = "https://www.pagasa.dost.gov.ph/regional-forecast/nlprsd";

// PAGASA NLPRSD Rainfall Advisory No. 2, 3 Dec 2026 (as parsed by pagasa-rain.ts).
const advisory: RainProduct = {
  kind: "advisory",
  number: 2,
  office: "NLPRSD",
  weatherSystem: "Easterlies / Shearline",
  issuedAt: "2026-12-03T06:00:00.000Z",
  levels: [],
  body: [
    "Light to Moderate to at times Heavy rains are expected over Aurora(Baler, San Luis), Quirino(Diffun), Cagayan(Peñablanca, Baggao), Isabela, Nueva Vizcaya, Ifugao, Apayao and Kalinga within the next 2 to 3 hours.",
  ],
  advice: "The public and the Disaster Risk Reduction and Management Offices concerned are advised to MONITOR the weather condition.",
};

const warning = (areas: string): RainProduct => ({
  kind: "warning",
  number: 4,
  office: "SLPRSD",
  weatherSystem: "Shearline",
  issuedAt: "2026-12-03T06:00:00.000Z",
  levels: [{ level: "YELLOW", areas, hazard: "FLOODING is possible in low lying areas." }],
  body: [],
  advice: "MONITOR the weather condition.",
});

describe("rainfall titles in the visitor's language", () => {
  it("an advisory naming 8 provinces: English title kept for shares; the page says 'and 5 more' / 'at 5 pa'", () => {
    const [inc] = rainIncidents("nlprsd", URL, advisory, NOW);
    expect(inc.title).toBe("Rainfall Advisory · Aurora, Quirino, Cagayan and 5 more");
    expect(incidentTitle(inc, "en")).toBe("Rainfall Advisory · Aurora, Quirino, Cagayan and 5 more");
    expect(incidentTitle(inc, "fil")).toBe("Rainfall Advisory · Aurora, Quirino, Cagayan at 5 pa");
  });

  it("a warning naming more than three provinces: level and PAGASA's product name kept, count translated", () => {
    const [inc] = rainIncidents("slprsd", URL, warning("Quezon(Infanta, General Nakar), Rizal, Laguna, Batangas and Cavite"), NOW);
    expect(inc.title).toBe("Heavy Rainfall Warning (Yellow) · Quezon, Rizal, Laguna and 2 more");
    expect(incidentTitle(inc, "fil")).toBe("Heavy Rainfall Warning (Yellow) · Quezon, Rizal, Laguna at 2 pa");
    expect(incidentTitle(inc, "en")).toBe(inc.title);
  });

  it("three provinces or fewer: PAGASA's own words, unchanged in both languages", () => {
    const [inc] = rainIncidents("slprsd", URL, warning("Quezon, Rizal and Laguna"), NOW);
    expect(inc.title).toBe("Heavy Rainfall Warning (Yellow) · Quezon, Rizal and Laguna");
    expect(incidentTitle(inc, "fil")).toBe(inc.title);
    expect(incidentTitle(inc, "en")).toBe(inc.title);
  });

  it("other events, and data saved before this change (no title metadata), keep their title", () => {
    const quake = { id: "PHIVOLCS:x", source: "PHIVOLCS", title: "M5.0 · 336 km SE of Balut Island", metadata: {} } as unknown as Incident;
    expect(incidentTitle(quake, "fil")).toBe(quake.title);
    const [inc] = rainIncidents("nlprsd", URL, advisory, NOW);
    const old = { ...inc, metadata: { ...inc.metadata, title_kind: null, title_provinces: null } };
    expect(incidentTitle(old, "fil")).toBe(inc.title);
  });
});

describe("dates in the visitor's language", () => {
  it("Filipino month names; clock time and PHT unchanged", () => {
    expect(formatDateTime("2026-12-03T06:47:00Z")).toBe("Dec 3, 2026, 2:47 PM PHT");
    expect(formatDateTime("2026-12-03T06:47:00Z", "fil")).toBe("Dis 3, 2026, 2:47 PM PHT");
  });
  it("event times on cards and lists", () => {
    const [inc] = rainIncidents("nlprsd", URL, advisory, NOW);
    expect(eventTimeFull(inc, "fil")).toMatch(/^Dis 3, 2026, /);
    expect(eventTimeWithAge(inc, "fil", { compact: true, now: NOW + 3_600_000 })).toMatch(/ · Dis 3$/);
    expect(eventTimeWithAge(inc, "en", { compact: true, now: NOW + 3_600_000 })).toMatch(/ · Dec 3$/);
  });
});
