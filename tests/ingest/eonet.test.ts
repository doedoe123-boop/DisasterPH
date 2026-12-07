import { afterEach, describe, expect, it, vi } from "vitest";
import { eonetEventType, fetchEonetEvents } from "@/lib/ingest/eonet";

// Shape of NASA EONET v3 /events (open events), trimmed to what the parser reads.
const event = (id: string, category: string, title: string) => ({
  id,
  title,
  categories: [{ id: category, title: category }],
  geometry: [{ date: "2026-12-06T00:00:00Z", type: "Point", coordinates: [121.0, 14.6] }],
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("NASA EONET categories", () => {
  it("maps the categories we can label and nothing else", () => {
    expect(eonetEventType("floods")).toBe("flood");
    expect(eonetEventType("wildfires")).toBe("wildfire");
    expect(eonetEventType("volcanoes")).toBe("volcano");
    expect(eonetEventType("severeStorms")).toBe("typhoon");
    for (const other of ["dustHaze", "seaLakeIce", "manmade", "drought", "tempExtremes", "waterColor", "snow", "unknown", "constructor"]) {
      expect(eonetEventType(other)).toBeNull();
    }
  });

  it("leaves out events of other categories instead of showing them as floods", async () => {
    const body = {
      events: [
        event("EONET_1", "floods", "Flooding, Luzon"),
        event("EONET_2", "dustHaze", "Haze over Manila"),
        event("EONET_3", "wildfires", "Wildfire, Luzon"),
        event("EONET_4", "somethingNew", "A category EONET adds later"),
      ],
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
    const incidents = await fetchEonetEvents();
    expect(incidents.map((i) => [i.id, i.event_type])).toEqual([
      ["EONET_1", "flood"],
      ["EONET_3", "wildfire"],
    ]);
  });
});
