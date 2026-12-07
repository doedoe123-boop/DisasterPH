import { getSupabaseAdmin } from "@/lib/supabase";
import { getIncidents, getSeenProductKeys, getSourceHealth } from "@/lib/ingest/store";
import { advisoryRecords, feedOf, productKeys, type AdvisoryFeed } from "@/lib/advisories/records";

/**
 * Writes the advisory versions read in one run to Supabase
 * (record_advisory_versions, supabase/007_advisories.sql).
 *
 * - Only feeds read completely since `since` are recorded (status "healthy").
 *   A failed fetch leaves the store holding older data, which is not a new
 *   sighting. A partial read ("degraded") is skipped too: the parsers keep
 *   last known events for the parts they could not read; recording that
 *   would log old data as seen, or a "new version" with less text. A partial
 *   or failed read records nothing and ends nothing.
 * - Each version carries the time its feed was read (not the time of this
 *   call), so a slow run can never record older content over newer.
 * - The keys of every product a complete read still shows are sent too:
 *   those DisasterPH displays, and those the fetchers saw but filtered out
 *   for display (store getSeenProductKeys). Only a product the agency
 *   stopped showing is ended.
 * - Skipped without Supabase. Throws on a database error: callers log it and
 *   carry on (recording never blocks the snapshot or the tsunami alerts).
 */

export interface AdvisoryRecordResult {
  feeds: AdvisoryFeed[];
  inserted: number;
  seen: number;
  stale: number;
  skipped: number;
  ended: number;
  busy: boolean;
}

const FEEDS: AdvisoryFeed[] = ["PHIVOLCS", "PHIVOLCS_VOLCANO", "PHIVOLCS_TSUNAMI", "PAGASA", "PAGASA_RAIN"];

export async function recordAdvisoryVersions(
  since: number,
  onlyFeeds?: readonly string[],
  timeoutMs = 8000,
): Promise<AdvisoryRecordResult | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;

  // Feeds read completely in this run, with the time each was read.
  const readAt = new Map<AdvisoryFeed, string>();
  for (const h of getSourceHealth()) {
    const feed = FEEDS.find((f) => f === h.source);
    if (!feed || (onlyFeeds && !onlyFeeds.includes(feed))) continue;
    if (h.status !== "healthy" || !h.last_success_at || !(Date.parse(h.last_success_at) >= since)) continue;
    readAt.set(feed, new Date(h.last_success_at).toISOString());
  }
  if (readAt.size === 0) return null;

  const incidents = getIncidents().filter((i) => {
    const feed = feedOf(i);
    return feed !== null && readAt.has(feed);
  });
  const rows = advisoryRecords(incidents).map((r) => ({ ...r, seen_at: readAt.get(r.feed)! }));
  // Products the pages still show: those DisasterPH displays, and those it
  // filtered out for display (past its age windows, no province matched).
  const presentKeys = [...new Set([...incidents.flatMap(productKeys), ...[...readAt.keys()].flatMap(getSeenProductKeys)])];
  const endFeeds = [...readAt].map(([feed, seen_at]) => ({ feed, seen_at }));

  const { data, error } = await getSupabaseAdmin()
    .rpc("record_advisory_versions", { p_rows: rows, p_end_feeds: endFeeds, p_present_keys: presentKeys })
    .abortSignal(AbortSignal.timeout(timeoutMs));
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) ?? {};
  return {
    feeds: [...readAt.keys()],
    inserted: Number(row.inserted ?? 0),
    seen: Number(row.seen ?? 0),
    stale: Number(row.stale ?? 0),
    skipped: Number(row.skipped ?? 0),
    ended: Number(row.ended ?? 0),
    busy: row.busy === true,
  };
}

/** Replaceable in tests. Never throws: a failure is logged and the caller carries on. */
export const advisoryRecorder = {
  async run(since: number, onlyFeeds?: readonly string[], timeoutMs?: number): Promise<AdvisoryRecordResult | null> {
    try {
      const result = await recordAdvisoryVersions(since, onlyFeeds, timeoutMs);
      if (result?.skipped) console.warn(`[advisories] ${result.skipped} version(s) could not be stored and were skipped`);
      if (result && (result.inserted || result.ended)) {
        console.log(`[advisories] recorded: ${result.inserted} new, ${result.seen} unchanged, ${result.ended} ended (${result.feeds.join(", ")})`);
      }
      return result;
    } catch (error) {
      console.warn("[advisories] not recorded:", error instanceof Error ? error.message : error);
      return null;
    }
  },
};
