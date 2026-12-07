import { createHash } from "node:crypto";
import { bulletinVersion, intensityGroups } from "@/lib/quake-intensity";
import type { Incident } from "@/types/incident";

/**
 * Advisory records (DisasterPH 2.0, F1): each version of an official PHIVOLCS
 * or PAGASA product, built from the incidents the parsers produced, ready for
 * public.record_advisory_versions (supabase/007_advisories.sql).
 *
 * Only the agency's own words go into official_text (fields the parsers copy
 * from the bulletin); nothing DisasterPH computes, no fetch times. Pure: no
 * I/O, so the same incidents always give the same records.
 */

/** Bump when a parser's output changes meaning, so stored versions show which parser read them. */
export const ADVISORY_PARSER_VERSION = "2026-12-07.1";

export type AdvisoryFeed = "PHIVOLCS" | "PHIVOLCS_VOLCANO" | "PHIVOLCS_TSUNAMI" | "PAGASA" | "PAGASA_RAIN";

export type AdvisoryProduct =
  | "tc_bulletin"
  | "rainfall_warning"
  | "rainfall_advisory"
  | "basin_status"
  | "volcano_bulletin"
  | "volcano_advisory"
  | "tsunami_info"
  | "earthquake_bulletin";

export interface AdvisoryRecord {
  source: "PHIVOLCS" | "PAGASA";
  feed: AdvisoryFeed;
  product: AdvisoryProduct;
  product_key: string;
  version_key: string | null;
  issued_at: string | null;
  source_url: string | null;
  title: string;
  official_text: string;
  parsed: Record<string, unknown>;
  parser_version: string;
  source_hash: string;
  parsed_hash: string;
}

/** The agency's own fields per product, in the order they are written out. */
const OFFICIAL_FIELDS: Record<AdvisoryProduct, string[]> = {
  tc_bulletin: ["headline", "tc_category", "tc_name", "bulletin_no", "center_text", "movement", "wind_speed_kph", "gust_kph", "forecast", "signals_json", "what_to_do", "precautions", "next_bulletin"],
  rainfall_warning: ["product_no", "office", "weather_system", "warning_level", "level_areas", "hazard", "body", "advice"],
  rainfall_advisory: ["product_no", "office", "weather_system", "body", "advice"],
  basin_status: ["basin_name", "basin_status", "observed_rain", "forecast_rain", "forecast_water"],
  volcano_bulletin: ["alert_level", "alert_status", "bulletin_date", "hazards", "prohibited", "seismicity", "so2_flux", "plume", "ground_deformation"],
  volcano_advisory: ["advisory_title", "advisory_issued_at", "advisory_text"],
  tsunami_info: ["tsunami_no", "tsunami_heading", "tsunami_issued_at", "tsunami_areas", "tsunami_evaluation", "action"],
  earthquake_bulletin: ["bulletin_no", "eq_magnitude_text", "magnitude", "depth_km", "source_place", "eq_origin", "eq_issued_at", "eq_reported_intensities", "eq_instrumental_intensities", "eq_expecting_damage", "eq_expecting_aftershocks", "eq_remarks"],
};

/** Place fields DisasterPH matched (kept in `parsed`, not in the agency text). */
const PLACE_FIELDS = ["warning_regions", "warning_provinces", "province_psgcs", "level_provinces", "signal_regions", "signal_provinces", "region_psgc", "near_region", "offshore", "pdz_radius_km", "location_approx"];

/** Earthquake bulletins recorded: M4.0 and above, or with reported intensities, or with damage expected. */
export const EQ_RECORD_MIN_MAGNITUDE = 4.0;

export function recordEarthquake(incident: Incident): boolean {
  const m = incident.metadata;
  return (
    Number(m.magnitude) >= EQ_RECORD_MIN_MAGNITUDE ||
    intensityGroups(m.eq_reported_intensities).length > 0 ||
    m.eq_expecting_damage === true
  );
}

/** The source-health feed that reads an incident's product, or null if it is not an advisory source. */
export function feedOf(incident: Incident): AdvisoryFeed | null {
  if (incident.source === "PAGASA") {
    if (incident.event_type === "typhoon") return "PAGASA";
    if (incident.event_type === "flood") return "PAGASA_RAIN";
    return null;
  }
  if (incident.source === "PHIVOLCS") {
    if (incident.event_type === "earthquake") return "PHIVOLCS";
    if (incident.event_type === "volcano") return "PHIVOLCS_VOLCANO";
    if (incident.event_type === "tsunami") return "PHIVOLCS_TSUNAMI";
  }
  return null;
}

const AGENCY_URL = /^https:\/\/([a-z0-9-]+\.)*(phivolcs|pagasa)\.dost\.gov\.ph(\/|$)/i;

function agencyUrl(...candidates: unknown[]): string | null {
  for (const c of candidates) if (typeof c === "string" && AGENCY_URL.test(c)) return c;
  return null;
}

/** PHIVOLCS volcano bulletin id ("…/activity-mvo?bid=15208&lang=en" → "bid 15208"). */
function phivolcsBid(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const bid = url.match(/[?&]bid=(\d+)/)?.[1];
  return bid ? `bid ${bid}` : null;
}

function iso(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function text(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value)) return value.map(String).join("\n");
  return String(value);
}

/** Agency text, one "field: value" block per present field. */
function officialText(fields: string[], metadata: Record<string, unknown>): string {
  return fields
    .map((f) => [f, text(metadata[f])] as const)
    .filter(([, v]) => v !== null)
    .map(([f, v]) => `${f}: ${v}`)
    .join("\n");
}

/**
 * Text as used for the source hash: whitespace collapsed, and any
 * "updated N minutes ago" style phrase removed (page furniture, not content).
 */
export function normaliseForHash(value: string): string {
  return value
    .replace(/\b(updated|as of|last updated)\s+\d+\s+(seconds?|minutes?|mins?|hours?|hrs?|days?)\s+ago\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** JSON with keys sorted at every level, so equal objects hash equally. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function pick(metadata: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (metadata[f] !== undefined && metadata[f] !== null) out[f] = metadata[f];
  return out;
}

function build(
  incident: Incident,
  feed: AdvisoryFeed,
  product: AdvisoryProduct,
  productKey: string,
  versionKey: string | null,
  issuedAt: string | null,
  sourceUrl: string | null,
  title: string,
): AdvisoryRecord | null {
  const m = incident.metadata as Record<string, unknown>;
  const official = officialText(OFFICIAL_FIELDS[product], m);
  if (!official) return null;
  const parsed = {
    event_type: incident.event_type,
    severity: incident.severity,
    latitude: incident.latitude,
    longitude: incident.longitude,
    region: incident.region,
    fields: pick(m, [...OFFICIAL_FIELDS[product], ...PLACE_FIELDS]),
  };
  const official_text = official.slice(0, 20_000);
  return {
    source: incident.source as "PHIVOLCS" | "PAGASA",
    feed,
    product,
    product_key: productKey,
    version_key: versionKey ? versionKey.slice(0, 200) : null,
    issued_at: issuedAt,
    source_url: sourceUrl,
    title: title.slice(0, 500) || productKey,
    official_text,
    parsed,
    parser_version: ADVISORY_PARSER_VERSION,
    source_hash: sha256(stableJson([productKey, versionKey ?? "", issuedAt ?? "", normaliseForHash(official_text)])),
    parsed_hash: sha256(stableJson(parsed)),
  };
}

/** The advisory versions in a set of incidents (other events give none). */
export function advisoryRecords(incidents: Incident[]): AdvisoryRecord[] {
  const out: AdvisoryRecord[] = [];
  for (const i of incidents) {
    const feed = feedOf(i);
    if (!feed) continue;
    const m = i.metadata as Record<string, unknown>;
    const push = (r: AdvisoryRecord | null) => r && out.push(r);
    switch (i.event_type) {
      case "typhoon":
        push(build(i, feed, "tc_bulletin", i.id, text(m.bulletin_no), iso(i.started_at), agencyUrl(m.pdf_url, m.bulletin_url), i.title));
        break;
      case "flood": {
        if (m.product === "basin") {
          // A basin page's own time only when it states one ("issued"), not when DisasterPH saw it.
          push(build(i, feed, "basin_status", i.id, null, m.time_kind === "issued" ? iso(i.started_at) : null, agencyUrl(m.bulletin_url), i.title));
        } else if (m.product === "rainfall_warning" || m.product === "rainfall_advisory") {
          const version = m.product_no != null ? `${text(m.office) ?? ""} No. ${m.product_no}`.trim() : null;
          push(build(i, feed, m.product, i.id, version, iso(i.started_at), agencyUrl(m.bulletin_url), i.title));
        }
        break;
      }
      case "volcano": {
        // The bulletin states its date only: midnight Philippine Time of that date.
        const day = typeof m.bulletin_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.bulletin_date) ? iso(`${m.bulletin_date}T00:00:00+08:00`) : null;
        push(build(i, feed, "volcano_bulletin", i.id, phivolcsBid(m.bulletin_url) ?? text(m.bulletin_date), day, agencyUrl(m.bulletin_url), i.title));
        if (typeof m.advisory_title === "string" && m.advisory_title) {
          push(build(i, feed, "volcano_advisory", `${i.id}:advisory`, text(m.advisory_url), iso(m.advisory_issued_at), agencyUrl(m.advisory_url), m.advisory_title));
        }
        break;
      }
      case "tsunami":
        push(build(i, feed, "tsunami_info", i.id, m.tsunami_no != null ? `No. ${m.tsunami_no}` : null, iso(m.tsunami_issued_at), agencyUrl(m.tsunami_url, m.bulletin_url, m.url), i.title));
        break;
      case "earthquake":
        if (recordEarthquake(i)) {
          push(build(i, feed, "earthquake_bulletin", i.id, bulletinVersion(m.bulletin_url) ?? text(m.bulletin_no), iso(m.eq_issued_at), agencyUrl(m.bulletin_url), i.title));
        }
        break;
    }
  }
  return out;
}
