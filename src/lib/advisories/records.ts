import { createHash } from "node:crypto";
import { bulletinVersion, intensityGroups } from "@/lib/quake-intensity";
import type { Incident } from "@/types/incident";

/**
 * Advisory records (DisasterPH 2.0, F1): each version of an official PHIVOLCS
 * or PAGASA product, built from the incidents the parsers produced, ready for
 * public.record_advisory_versions (supabase/007_advisories.sql).
 *
 * official_text holds only text the agency published, as the parsers copied
 * it (field: value lines). What DisasterPH derives (matched places, severity,
 * coordinates, office labels) goes in `parsed`. Pure: no I/O, no clock, so the
 * same incidents always give the same records.
 */

/** Bump when a parser's output changes meaning, so stored versions show which parser read them. */
export const ADVISORY_PARSER_VERSION = "2026-12-07.2";

export type AdvisoryFeed = "PHIVOLCS" | "PHIVOLCS_VOLCANO" | "PHIVOLCS_TSUNAMI" | "PAGASA" | "PAGASA_RAIN";

export type AdvisoryProduct =
  | "tc_bulletin"
  | "rainfall_warning"
  | "rainfall_advisory"
  | "basin_status"
  | "basin_bulletin"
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
  tc_bulletin: ["headline", "tc_category", "tc_name", "bulletin_no", "center_text", "movement", "strength", "forecast", "signals_text", "what_to_do", "precautions", "next_bulletin"],
  rainfall_warning: ["product_no", "weather_system", "warning_level", "level_areas", "hazard", "body", "advice"],
  rainfall_advisory: ["product_no", "weather_system", "body", "advice"],
  // From PAGASA's basin table (always read with the flood page).
  basin_status: ["basin_name", "basin_status"],
  // From the basin's own page, only when it was read and states its issue time.
  basin_bulletin: ["basin_name", "basin_status", "observed_rain", "forecast_rain", "forecast_water"],
  volcano_bulletin: ["bulletin_level", "alert_status", "bulletin_date", "province", "hazards", "prohibited", "parameters_text"],
  volcano_advisory: ["advisory_title", "advisory_issued_at", "advisory_text"],
  tsunami_info: ["tsunami_no", "tsunami_heading", "tsunami_issued_at", "evaluation", "action", "tsunami_areas", "arrival_from", "arrival_to", "quake_place", "magnitude", "depth_km"],
  earthquake_bulletin: ["bulletin_no", "eq_magnitude_text", "magnitude", "depth_km", "source_place", "eq_origin", "eq_issued_at", "eq_reported_intensities", "eq_instrumental_intensities", "eq_expecting_damage", "eq_expecting_aftershocks", "eq_remarks"],
};

/** What DisasterPH derived (kept in `parsed`, not in the agency text). */
const DERIVED_FIELDS = [
  "warning_regions", "warning_provinces", "province_psgcs", "level_provinces", "signal_regions", "signal_provinces",
  "region_psgc", "near_region", "offshore", "pdz_radius_km", "location_approx", "office", "alert_level",
  "wind_speed_kph", "gust_kph", "signal_number", "signals_json", "newer_pdf_no", "newer_pdf_url",
];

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

/* ── Cleaning: nothing a scraped page contains may make the database reject a batch ── */

/** Text safe for Postgres text/jsonb: no NUL, no lone surrogates, at most `max` characters. */
export function cleanText(value: string, max = 20_000): string {
  let s = value.replace(/\u0000/g, "");
  if (s.length > max) s = s.slice(0, max);
  return s.toWellFormed();
}

function cleanDeep(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value, 20_000);
  if (Array.isArray(value)) return value.map(cleanDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [cleanText(k, 200), cleanDeep(v)]));
  }
  if (typeof value === "number" && !Number.isFinite(value)) return null;
  return value;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** A key of at most 200 characters: long ones keep a prefix and end in a hash of the whole. */
function boundedKey(key: string): string {
  const k = cleanText(key, 10_000);
  return k.length <= 200 ? k : `${k.slice(0, 150)}#${sha256(k).slice(0, 32)}`;
}

/** https URL on a PHIVOLCS or PAGASA host (no user, no port), canonical; else null. */
export function agencyUrl(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (typeof c !== "string" || c.length > 2000) continue;
    try {
      const u = new URL(c);
      if (u.protocol !== "https:" || u.username || u.password || u.port) continue;
      if (!/^([a-z0-9-]+\.)*(phivolcs|pagasa)\.dost\.gov\.ph$/.test(u.hostname)) continue;
      return u.href;
    } catch {
      /* not a URL */
    }
  }
  return null;
}

/** ISO time from an agency field, or null (unparseable, or a year outside 1900 to 2999). */
function iso(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  const t = Date.parse(value);
  if (!Number.isFinite(t)) return null;
  const year = new Date(t).getUTCFullYear();
  return year >= 1900 && year <= 2999 ? new Date(t).toISOString() : null;
}

/** PHIVOLCS volcano bulletin or advisory id ("…?bid=15208&lang=en" → "bid 15208"). */
function phivolcsBid(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const bid = url.match(/[?&]bid=(\d+)/)?.[1];
  return bid ? `bid ${bid}` : null;
}

function text(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (Array.isArray(value)) return value.map(String).join("\n");
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

/** PAGASA's wind signal areas as text, in a fixed form (from DisasterPH's parsed signals). */
function signalsText(json: unknown): string | null {
  if (typeof json !== "string") return null;
  try {
    const signals = JSON.parse(json) as { level: number; luzon?: string[]; visayas?: string[]; mindanao?: string[] }[];
    const lines = signals.map((s) => {
      const parts = (["luzon", "visayas", "mindanao"] as const)
        .filter((k) => s[k]?.length)
        .map((k) => `${k[0].toUpperCase()}${k.slice(1)}: ${s[k]!.join("; ")}`);
      return `Signal No. ${s.level} — ${parts.join(" / ")}`;
    });
    return lines.length ? lines.join("\n") : null;
  } catch {
    return null;
  }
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

/** Largest `parsed` stored (characters of JSON); a larger one is not recorded. */
const MAX_PARSED_CHARS = 64_000;

function build(
  incident: Incident,
  metadata: Record<string, unknown>,
  feed: AdvisoryFeed,
  product: AdvisoryProduct,
  productKey: string,
  versionKey: string | null,
  issuedAt: string | null,
  sourceUrl: string | null,
  title: string,
): AdvisoryRecord | null {
  const official_text = cleanText(officialText(OFFICIAL_FIELDS[product], metadata));
  if (!official_text) return null;
  const parsed = cleanDeep({
    event_type: incident.event_type,
    severity: incident.severity,
    latitude: incident.latitude,
    longitude: incident.longitude,
    region: incident.region,
    fields: pick(metadata, [...OFFICIAL_FIELDS[product], ...DERIVED_FIELDS]),
  }) as Record<string, unknown>;
  if (stableJson(parsed).length > MAX_PARSED_CHARS) return null;
  const key = boundedKey(productKey);
  const version = versionKey ? boundedKey(versionKey) : null;
  return {
    source: incident.source as "PHIVOLCS" | "PAGASA",
    feed,
    product,
    product_key: key,
    version_key: version,
    issued_at: issuedAt,
    source_url: sourceUrl,
    title: cleanText(title, 500) || key,
    official_text,
    parsed,
    parser_version: ADVISORY_PARSER_VERSION,
    source_hash: sha256(stableJson([key, version ?? "", issuedAt ?? "", normaliseForHash(official_text)])),
    parsed_hash: sha256(stableJson(parsed)),
  };
}

/** The product keys an incident stands for (also when no version could be built), for ending. */
export function productKeys(incident: Incident): string[] {
  const feed = feedOf(incident);
  if (!feed) return [];
  const m = incident.metadata as Record<string, unknown>;
  const keys = [boundedKey(incident.id)];
  if (incident.event_type === "flood" && m.product === "basin") keys.push(boundedKey(`${incident.id}:bulletin`));
  const bid = phivolcsBid(m.advisory_url);
  if (incident.event_type === "volcano" && bid) keys.push(boundedKey(`${incident.id}:advisory:${bid}`));
  return keys;
}

/** The advisory versions in a set of incidents (other events give none). One per product key. */
export function advisoryRecords(incidents: Incident[]): AdvisoryRecord[] {
  const byKey = new Map<string, AdvisoryRecord>();
  for (const i of incidents) {
    const feed = feedOf(i);
    if (!feed) continue;
    const m = i.metadata as Record<string, unknown>;
    const push = (r: AdvisoryRecord | null) => r && byKey.set(r.product_key, r);
    switch (i.event_type) {
      case "typhoon": {
        const meta = { ...m, signals_text: signalsText(m.signals_json) };
        push(build(i, meta, feed, "tc_bulletin", i.id, text(m.bulletin_no), iso(i.started_at), agencyUrl(m.pdf_url, m.bulletin_url), i.title));
        break;
      }
      case "flood": {
        if (m.product === "basin") {
          push(build(i, m, feed, "basin_status", i.id, text(m.basin_status), null, agencyUrl(m.bulletin_url), i.title));
          // The basin page's forecast only when the page was read and states its issue time.
          if (m.time_kind === "issued") {
            push(build(i, m, feed, "basin_bulletin", `${i.id}:bulletin`, null, iso(i.started_at), agencyUrl(m.bulletin_url), i.title));
          }
        } else if (m.product === "rainfall_warning" || m.product === "rainfall_advisory") {
          // Version from the PRSD page ("slprsd No. 4"), not DisasterPH's office label.
          const page = typeof m.part === "string" ? m.part.replace(/^rain:/, "") : "";
          const version = m.product_no != null ? `${page} No. ${m.product_no}`.trim() : null;
          push(build(i, m, feed, m.product, i.id, version, iso(i.started_at), agencyUrl(m.bulletin_url), i.title));
        }
        break;
      }
      case "volcano": {
        // Only a bulletin at the level it states itself: when the list's level differs,
        // DisasterPH shows the higher one and the bulletin's details are left out.
        // PHIVOLCS gives the bulletin's date only: no issue time (the date is in the text).
        if (typeof m.bulletin_level === "number" && m.bulletin_level === m.alert_level && agencyUrl(m.bulletin_url)) {
          push(build(i, m, feed, "volcano_bulletin", i.id, phivolcsBid(m.bulletin_url) ?? text(m.bulletin_date), null, agencyUrl(m.bulletin_url), i.title));
        }
        const bid = phivolcsBid(m.advisory_url);
        if (typeof m.advisory_title === "string" && m.advisory_title && bid) {
          push(build(i, m, feed, "volcano_advisory", `${i.id}:advisory:${bid}`, bid, iso(m.advisory_issued_at), agencyUrl(m.advisory_url), m.advisory_title));
        }
        break;
      }
      case "tsunami":
        push(build(i, m, feed, "tsunami_info", i.id, m.tsunami_no != null ? `No. ${m.tsunami_no}` : null, iso(m.tsunami_issued_at), agencyUrl(m.bulletin_url), i.title));
        break;
      case "earthquake":
        // Only once PHIVOLCS's bulletin was read: a list-only row would be a second
        // "version" of the same bulletin when its details arrive.
        if (m.eq_bulletin_loaded === true && recordEarthquake(i)) {
          push(build(i, m, feed, "earthquake_bulletin", i.id, bulletinVersion(m.bulletin_url) ?? text(m.bulletin_no), iso(m.eq_issued_at), agencyUrl(m.bulletin_url), i.title));
        }
        break;
    }
  }
  return [...byKey.values()];
}
