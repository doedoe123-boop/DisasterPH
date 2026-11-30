import type { AlertEvent, Incident } from "@/types/incident";

/*
 * Closed-tab Web Push for PHIVOLCS tsunami warnings and advisories.
 *
 * Pushes go to every subscriber with background alerts on, for any part of
 * the Philippines: saved places never leave the device, so the server does
 * not know anyone's regions. Tsunami warnings and advisories are rare.
 *
 * The text is PHIVOLCS's own heading and recommended action (English, as
 * published), with the areas and the time issued. One push per bulletin:
 * a new readable bulletin, or a newer bulletin that exists only as a PDF,
 * makes a new push key.
 */

/** Bulletins older than this are not pushed (e.g. right after setup, or after a long outage). */
export const TSUNAMI_PUSH_MAX_AGE_MS = 3 * 3_600_000;

const MAX_BODY = 300;

function firstLine(value: unknown): string {
  return typeof value === "string" ? (value.split("\n").map((s) => s.trim()).find(Boolean) ?? "") : "";
}

function lineList(value: unknown): string[] {
  return typeof value === "string" ? value.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

function phtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
    day: "numeric",
    month: "short",
  });
}

function clip(text: string): string {
  return text.length <= MAX_BODY ? text : `${text.slice(0, MAX_BODY - 1).trimEnd()}…`;
}

/** The push key: one push per event, bulletin number and (if any) newer PDF number. */
export function tsunamiPushKey(incident: Incident): string {
  const m = incident.metadata;
  const pdf = m.newer_pdf_no != null ? `:pdf${String(m.newer_pdf_no)}` : "";
  return `tsunami:${incident.external_id}:no${String(m.tsunami_no ?? "?")}${pdf}`;
}

/** Alerts to push for tsunami events now in effect (warnings and advisories issued recently). */
export function tsunamiPushAlerts(incidents: Incident[], now = Date.now()): AlertEvent[] {
  return incidents.flatMap((incident) => {
    if (incident.event_type !== "tsunami") return [];
    const m = incident.metadata;
    const kind = m.tsunami_kind;
    if (kind !== "warning" && kind !== "advisory") return [];
    const heading = typeof m.tsunami_heading === "string" ? m.tsunami_heading : "";
    if (!heading) return [];
    const issued = Date.parse(incident.updated_at);
    if (!Number.isFinite(issued) || now - issued > TSUNAMI_PUSH_MAX_AGE_MS) return [];

    const areas = lineList(m.tsunami_areas);
    const areaText = areas.length > 4 ? `${areas.slice(0, 4).join(", ")} and ${areas.length - 4} more` : areas.join(", ");
    const time = phtTime(incident.updated_at);
    const parts =
      m.newer_pdf_no != null
        ? [
            `PHIVOLCS has issued Tsunami Information No. ${String(m.newer_pdf_no)} as a PDF. Open it for the latest.`,
            areaText && `Areas: ${areaText}.`,
          ]
        : [
            firstLine(m.action),
            areaText && `Areas: ${areaText}.`,
            time && `Issued ${time} PHT.`,
          ];
    const key = tsunamiPushKey(incident);

    return [{
      id: `${key}:${incident.updated_at}`,
      dedupeKey: key,
      incidentId: incident.id,
      incidentTitle: `PHIVOLCS: ${heading}`,
      incidentSeverity: incident.severity,
      incidentRegion: incident.region,
      incidentRegions: typeof m.warning_regions === "string" ? m.warning_regions.split("|").filter(Boolean) : [],
      trigger: incident.severity === "critical" ? "new-critical" : "new-warning",
      placeIds: [],
      placeLabels: [],
      generatedAt: new Date(now).toISOString(),
      updatedAt: incident.updated_at,
      message: clip(parts.filter(Boolean).join(" ")),
      // The newer PDF bulletin when there is one, else the bulletin read.
      sourceUrl: String((m.newer_pdf_no != null ? m.newer_pdf_url : m.bulletin_url) ?? "") || undefined,
    }];
  });
}
