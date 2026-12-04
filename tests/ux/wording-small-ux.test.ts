import { describe, expect, it } from "vitest";
import { rainIncidents, type RainProduct } from "@/lib/ingest/pagasa-rain";
import { rainAreaStatus } from "@/lib/map-area-layers";
import { plainAlertInterpretation } from "@/lib/plain-alert";
import { quakeExpectation, quakeSetting } from "@/lib/quake-advice";
import { MAX_PLACES, createPlace, reinsertPlace } from "@/lib/saved-places";
import type { Incident, SavedPlace, SourceStatus } from "@/types/incident";

const quake = (lat: number, lon: number, metadata: Record<string, unknown> = {}, magnitude = 5.0): Incident =>
  ({
    id: `PHIVOLCS:${lat},${lon}`,
    source: "PHIVOLCS",
    event_type: "earthquake",
    severity: "warning",
    title: `M${magnitude.toFixed(1)} · test`,
    latitude: lat,
    longitude: lon,
    metadata: { magnitude, depth_km: 10, ...metadata },
  }) as unknown as Incident;

describe("earthquake wording (QA #11)", () => {
  it("PHIVOLCS's expectations read as one plain sentence, in both languages", () => {
    expect(quakeExpectation({ eq_expecting_damage: false, eq_expecting_aftershocks: false }, "en")).toBe("PHIVOLCS does not expect damage or aftershocks.");
    expect(quakeExpectation({ eq_expecting_damage: true, eq_expecting_aftershocks: true }, "en")).toBe("PHIVOLCS expects damage and aftershocks.");
    expect(quakeExpectation({ eq_expecting_damage: false, eq_expecting_aftershocks: true }, "en")).toBe("PHIVOLCS expects aftershocks, but not damage.");
    expect(quakeExpectation({ eq_expecting_damage: true }, "en")).toBe("PHIVOLCS expects damage.");
    expect(quakeExpectation({ eq_expecting_damage: false, eq_expecting_aftershocks: false }, "fil")).toBe("Hindi inaasahan ng PHIVOLCS ang pinsala o aftershock.");
    expect(quakeExpectation({}, "en")).toBeNull(); // bulletin not read: nothing claimed
  });

  // The QA's quake: M5.0, 336 km SE of Balut Island (Davao Occidental), far out at sea.
  const farOffshore = quake(3.1, 127.6, { eq_expecting_damage: false, eq_expecting_aftershocks: false });

  it("a quake far offshore that PHIVOLCS expects no damage from: no 'check your home'", () => {
    expect(quakeSetting(farOffshore).kind).toBe("offshore");
    const en = plainAlertInterpretation(farOffshore, "en");
    expect(en).not.toMatch(/check your home|glass/i);
    expect(en).toMatch(/^The epicentre is at sea, not near the coast./);
    expect(en).toContain("PHIVOLCS does not expect damage.");
    expect(en).toMatch(/tsunami information/);
    expect(en).not.toMatch(/\bsafe\b/i);
    expect(plainAlertInterpretation(farOffshore, "fil")).not.toMatch(/Suriin ang bahay|salamin/);
  });

  it("the felt-shaking advice stays for quakes on land, damage expected, or Intensity V and up", () => {
    const davao = quake(7.07, 125.6); // Davao City, on land
    expect(quakeSetting(davao).kind).toBe("felt");
    expect(plainAlertInterpretation(davao, "en")).toMatch(/Check your home/);
    expect(quakeSetting(quake(3.1, 127.6, { eq_expecting_damage: true })).kind).toBe("felt");
    expect(quakeSetting(quake(3.1, 127.6, { eq_reported_intensities: "5|Sarangani, Davao Occidental" })).kind).toBe("felt");
    // Intensity IV far out at sea does not bring it back.
    expect(quakeSetting(quake(3.1, 127.6, { eq_reported_intensities: "4|Sarangani, Davao Occidental" })).kind).toBe("offshore");
  });
});

const NOW = Date.parse("2026-12-04T06:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const rain = (lastSuccessMinAgo: number | null): SourceStatus[] => [
  {
    source: "PAGASA_RAIN",
    status: lastSuccessMinAgo === null ? "unavailable" : "healthy",
    last_fetch_at: ago(1),
    last_success_at: lastSuccessMinAgo === null ? null : ago(lastSuccessMinAgo),
    latency_ms: 300,
    notes: "",
  },
];
const warning: RainProduct = {
  kind: "warning",
  number: 3,
  office: "SLPRSD",
  weatherSystem: "Shearline",
  issuedAt: ago(30),
  levels: [{ level: "ORANGE", areas: "Albay and Camarines Sur", hazard: "FLOODING is threatening." }],
  body: [],
  advice: "MONITOR the weather condition.",
};

describe("Layers panel: rainfall warning areas line (QA #7)", () => {
  it("'none right now' only when PAGASA was read recently, with that time", () => {
    expect(rainAreaStatus([], rain(2), NOW)).toEqual({ kind: "none", checkedAt: ago(2) });
  });
  it("'unavailable' when PAGASA was not read recently or failed: never an implied all-clear", () => {
    expect(rainAreaStatus([], rain(120), NOW)).toEqual({ kind: "unavailable" });
    expect(rainAreaStatus([], rain(null), NOW)).toEqual({ kind: "unavailable" });
    expect(rainAreaStatus([], [], NOW)).toEqual({ kind: "unavailable" });
  });
  it("no extra line when there are areas to shade", () => {
    const incidents = rainIncidents("slprsd", "https://www.pagasa.dost.gov.ph/regional-forecast/slprsd", warning, NOW);
    expect(rainAreaStatus(incidents, rain(2), NOW)).toEqual({ kind: "areas", count: 2 });
    // A warning naming no province we have a shape for: still never "none".
    const unmapped = incidents.map((i) => ({ ...i, metadata: { ...i.metadata, province_psgcs: "" } }));
    expect(rainAreaStatus(unmapped, rain(2), NOW)).toEqual({ kind: "areas", count: 0 });
  });
});

describe("saved places: Undo after removing (QA #12)", () => {
  const make = (label: string) => createPlace({ label, tag: "home", latitude: 14.6, longitude: 121 }) as SavedPlace;
  const [a, b, c] = [make("Home"), make("Lola's house"), make("School")];

  it("puts the place back where it was", () => {
    expect(reinsertPlace([a, c], b, 1).map((p) => p.label)).toEqual(["Home", "Lola's house", "School"]);
    expect(reinsertPlace([a], c, 5).map((p) => p.label)).toEqual(["Home", "School"]);
  });
  it("does nothing if the place is already back or the list is full", () => {
    const list = [a, b];
    expect(reinsertPlace(list, b, 0)).toBe(list);
    const full = Array.from({ length: MAX_PLACES }, (_, i) => make(`P${i}`));
    expect(reinsertPlace(full, a, 0)).toBe(full);
  });
});
