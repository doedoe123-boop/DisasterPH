import { getSupabaseAdmin } from "@/lib/supabase";
import { getIncidents, getSourceHealth } from "@/lib/ingest/store";
import { advisoryRecords, feedOf, type AdvisoryFeed } from "@/lib/advisories/records";

/**
 * Writes the advisory versions read in one run to Supabase
 * (record_advisory_versions, supabase/007_advisories.sql).
 *
 * - Only feeds read completely since `since` are recorded (status "healthy").
 *   A failed fetch leaves the store holding older data, which is not a new
 *   sighting. A partial read ("degraded") is skipped too: the parsers keep
 *   last known events for the parts they could not read, and a volcano whose
 *   daily bulletin could not be read comes through with its level only;
 *   recording that would log old data as seen, or a "new version" with less
 *   text. A partial or failed read records nothing and ends nothing.
 * - A complete read may end the products that are no longer listed.
 * - Skipped without Supabase. Throws on a database error: callers log it and
 *   carry on (recording never blocks the snapshot or the tsunami check).
 */

const RECORD_TIMEOUT_MS = 8000;

export interface AdvisoryRecordResult {
  feeds: AdvisoryFeed[];
  complete: AdvisoryFeed[];
  inserted: number;
  seen: number;
  stale: number;
  ended: number;
}

export async function recordAdvisoryVersions(since: number, onlyFeeds?: readonly string[]): Promise<AdvisoryRecordResult | null> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;

  const health = getSourceHealth();
  const read = (h: (typeof health)[number]) => h.last_success_at !== null && h.last_success_at !== undefined && Date.parse(h.last_success_at) >= since;
  const FEEDS: AdvisoryFeed[] = ["PHIVOLCS", "PHIVOLCS_VOLCANO", "PHIVOLCS_TSUNAMI", "PAGASA", "PAGASA_RAIN"];
  const feeds = FEEDS.filter((f) => (!onlyFeeds || onlyFeeds.includes(f)) && health.some((h) => h.source === f && read(h) && h.status === "healthy"));
  if (feeds.length === 0) return null;
  const complete = feeds;

  const rows = advisoryRecords(getIncidents().filter((i) => {
    const feed = feedOf(i);
    return feed !== null && feeds.includes(feed);
  }));

  const { data, error } = await getSupabaseAdmin()
    .rpc("record_advisory_versions", { p_rows: rows, p_seen_at: new Date().toISOString(), p_end_feeds: complete })
    .abortSignal(AbortSignal.timeout(RECORD_TIMEOUT_MS));
  if (error) throw new Error(error.message);
  const row = (Array.isArray(data) ? data[0] : data) ?? {};
  return {
    feeds,
    complete,
    inserted: Number(row.inserted ?? 0),
    seen: Number(row.seen ?? 0),
    stale: Number(row.stale ?? 0),
    ended: Number(row.ended ?? 0),
  };
}

/** Replaceable in tests. Never throws: a failure is logged and the caller carries on. */
export const advisoryRecorder = {
  async run(since: number, onlyFeeds?: readonly string[]): Promise<AdvisoryRecordResult | null> {
    try {
      const result = await recordAdvisoryVersions(since, onlyFeeds);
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
