import { t, type Locale } from "@/lib/i18n";
import type { Incident } from "@/types/incident";

/** At most this many province names in a title; the rest are counted. */
export const TITLE_MAX_NAMES = 3;

/**
 * The title shown on screen. Incidents keep an English `title` (for shared
 * links and pushes). PAGASA rainfall titles that name more provinces than
 * fit are rebuilt here in the visitor's language from `title_kind` (PAGASA's
 * product name, as published) and `title_provinces` (one name per line):
 * "Rainfall Advisory · Aurora, Quirino, Cagayan at 5 pa". Everything else,
 * and titles naming three provinces or fewer (PAGASA's own words), is shown
 * as stored.
 */
export function incidentTitle(incident: Incident, locale: Locale): string {
  const kind = incident.metadata.title_kind;
  const provinces = incident.metadata.title_provinces;
  if (incident.source !== "PAGASA" || typeof kind !== "string" || typeof provinces !== "string") return incident.title;
  const names = provinces.split("\n").map((n) => n.trim()).filter(Boolean);
  if (names.length <= TITLE_MAX_NAMES) return incident.title;
  const list = t(locale)
    .common.list.titleMore.replace("{list}", names.slice(0, TITLE_MAX_NAMES).join(", "))
    .replace("{n}", String(names.length - TITLE_MAX_NAMES));
  return `${kind} · ${list}`;
}
