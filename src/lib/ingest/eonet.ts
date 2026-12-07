import type {
  Incident,
  IncidentEventType,
  IncidentSeverity,
} from "@/types/incident";
import { PH_BOUNDS, regionMetadata } from "./regions";

/*
 * NASA EONET v3 — supplementary reference source only.
 * EONET events are filtered to the Philippine bounding box and marked
 * as "reference-only" in metadata so the UI can surface the appropriate
 * confidence disclaimer.
 */

const EONET_API = "https://eonet.gsfc.nasa.gov/api/v3/events";

const CATEGORY_MAP: Record<string, IncidentEventType> = {
  severeStorms: "typhoon",
  floods: "flood",
  earthquakes: "earthquake",
  volcanoes: "volcano",
  landslides: "landslide",
  wildfires: "wildfire",
};

/**
 * Our event type for an EONET category, or null when none fits (dust and haze,
 * sea and lake ice, man-made, drought, temperature extremes, water colour,
 * snow, or a category EONET adds later). Those events are left out rather
 * than shown under a wrong label.
 */
export function eonetEventType(categoryId: string): IncidentEventType | null {
  return Object.hasOwn(CATEGORY_MAP, categoryId) ? CATEGORY_MAP[categoryId] : null;
}

function isInPhilippines(lon: number, lat: number): boolean {
  return (
    lat >= PH_BOUNDS.minLat &&
    lat <= PH_BOUNDS.maxLat &&
    lon >= PH_BOUNDS.minLon &&
    lon <= PH_BOUNDS.maxLon
  );
}

export async function fetchEonetEvents(): Promise<Incident[]> {
  const res = await fetch(`${EONET_API}?status=open&limit=50`, {
    signal: AbortSignal.timeout(15_000),
    headers: { Accept: "application/json" },
  });

  if (!res.ok) throw new Error(`EONET API returned ${res.status}`);

  const data = await res.json();
  const events: unknown[] = data.events ?? [];
  const incidents: Incident[] = [];

  for (const raw of events) {
    if (!raw || typeof raw !== "object") continue;
    const event = raw as Record<string, unknown>;

    const geometry = event.geometry as
      | Array<Record<string, unknown>>
      | undefined;
    if (!geometry?.length) continue;

    const latest = geometry[geometry.length - 1];
    const coordArr = latest.coordinates as number[] | undefined;
    if (!coordArr || coordArr.length < 2) continue;
    const [lon, lat] = coordArr;

    if (!isInPhilippines(lon, lat)) continue;

    const categories = event.categories as
      | Array<Record<string, string>>
      | undefined;
    const categoryId = categories?.[0]?.id ?? "unknown";
    const eventType = eonetEventType(categoryId);
    if (!eventType) continue;
    const severity = deriveSeverity(categoryId, latest);

    const firstGeo = geometry[0];

    // Build track points from multi-geometry events (storms)
    const trackPoints =
      eventType === "typhoon" && geometry.length > 1
        ? JSON.stringify(
            geometry.map((g) => {
              const c = (g.coordinates ?? [0, 0]) as number[];
              return {
                lon: c[0],
                lat: c[1],
                time:
                  typeof g.date === "string"
                    ? g.date
                    : new Date().toISOString(),
                forecast: false,
                windSpeedKph:
                  typeof g.magnitudeValue === "number"
                    ? Math.round(g.magnitudeValue * 1.852) // knots → kph
                    : undefined,
              };
            }),
          )
        : null;

    incidents.push({
      id: String(event.id),
      source: "EONET",
      external_id: String(event.id),
      event_type: eventType,
      title: String(event.title ?? "Unnamed EONET event"),
      description:
        typeof event.description === "string" && event.description
          ? event.description
          : `Reference event from NASA EONET (${categories?.[0]?.title ?? categoryId}). For situational awareness only — not an official Philippine advisory.`,
      latitude: lat,
      longitude: lon,
      severity,
      region: regionMetadata(lat, lon).region,
      started_at:
        typeof firstGeo?.date === "string"
          ? firstGeo.date
          : new Date().toISOString(),
      updated_at:
        typeof latest.date === "string"
          ? latest.date
          : new Date().toISOString(),
      metadata: {
        eonet_link: typeof event.link === "string" ? event.link : "",
        category: categoryId,
        magnitude_value: (latest.magnitudeValue as number) ?? null,
        magnitude_unit: (latest.magnitudeUnit as string) ?? null,
        confidence: "reference-only",
        ...regionMetadata(lat, lon).metadata,
        note: "EONET data is supplementary. Refer to PAGASA/PHIVOLCS for official advisories.",
        ...(trackPoints ? { track_points: trackPoints } : {}),
        ...(eventType === "typhoon" && latest.magnitudeValue != null
          ? {
              wind_speed_kph: Math.round(
                (latest.magnitudeValue as number) * 1.852,
              ),
            }
          : {}),
      },
    });
  }

  return incidents;
}

/* ── Helpers ── */

function deriveSeverity(
  category: string,
  geo: Record<string, unknown>,
): IncidentSeverity {
  const mag = geo.magnitudeValue as number | null;
  if (mag == null) return "watch";

  if (category === "earthquakes") {
    if (mag >= 6.5) return "critical";
    if (mag >= 5.0) return "warning";
    if (mag >= 4.0) return "watch";
    return "advisory";
  }
  if (category === "severeStorms") {
    if (mag >= 100) return "critical";
    if (mag >= 64) return "warning";
    if (mag >= 34) return "watch";
    return "advisory";
  }
  return "watch";
}
