import type { SourceStatus } from "@/types/incident";

/*
 * When may the page say "none"? Only from a recent, successful read of the
 * source. A source that worked once and has failed since (or whose last read
 * is old) tells us nothing about now: say "unavailable" instead of "none".
 * Used by the hazard tabs, the empty-tab text and the status line.
 */

/** A source counts as current if it was read successfully this recently (as "delayed" in the store). */
export const SOURCE_FRESH_MS = 15 * 60_000;

function find(sources: SourceStatus[], key: SourceStatus["source"]): SourceStatus | undefined {
  return sources.find((s) => s.source === key);
}

/** Read successfully within the last 15 minutes. */
export function readRecently(sources: SourceStatus[], key: SourceStatus["source"], now: number = Date.now()): boolean {
  const s = find(sources, key);
  if (!s || s.status === "unavailable" || !s.last_success_at) return false;
  const at = Date.parse(s.last_success_at);
  return Number.isFinite(at) && now - at < SOURCE_FRESH_MS;
}

/** PAGASA read recently and its bulletin page says no tropical cyclone bulletin is active. */
export function noCycloneConfirmed(sources: SourceStatus[], now: number = Date.now()): boolean {
  return readRecently(sources, "PAGASA", now) && find(sources, "PAGASA")?.bulletin_state === "none";
}

/** Every PAGASA rainfall and flood page read recently (a partly read set cannot confirm "none"). */
export function noRainConfirmed(sources: SourceStatus[], now: number = Date.now()): boolean {
  return readRecently(sources, "PAGASA_RAIN", now) && find(sources, "PAGASA_RAIN")?.status === "healthy";
}
