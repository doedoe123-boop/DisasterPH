import { getSupabaseAdmin } from "@/lib/supabase";
import type { StoreState } from "./store";

/*
 * The last refresh, saved in Supabase (table incidents_snapshot, one row,
 * supabase/005_incidents_snapshot.sql) so a cold serverless instance can
 * answer at once instead of scraping every source first. Server only: the
 * table has RLS on and no public policies; only the service role reads and
 * writes it. Source health is saved as it was, so freshness ("None active"
 * vs "Unavailable") is still judged against the time now, never the time
 * of the snapshot.
 */

export interface Snapshot {
  /** When this data was produced (the refresh that saved it). */
  generatedAt: number;
  state: StoreState;
}

export interface SnapshotBackend {
  /** The saved snapshot, or null if none was saved yet. Throws if it can't be read. */
  read(): Promise<Snapshot | null>;
  /** Save, unless the saved one is newer or the same age. True if written. Throws on error. */
  write(snapshot: Snapshot): Promise<boolean>;
}

const PAYLOAD_VERSION = 1;

interface SnapshotRow {
  generated_at: string;
  payload: { version: number } & StoreState;
}

function isState(p: unknown): p is SnapshotRow["payload"] {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return o.version === PAYLOAD_VERSION && Array.isArray(o.incidents) && Array.isArray(o.health) && Array.isArray(o.tsunamiInfos);
}

export const supabaseSnapshotBackend: SnapshotBackend = {
  async read() {
    const { data, error } = await getSupabaseAdmin()
      .from("incidents_snapshot")
      .select("generated_at, payload")
      .eq("id", 1)
      .maybeSingle<SnapshotRow>();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const generatedAt = Date.parse(data.generated_at);
    // A payload from another version of the app is ignored (treated as none).
    if (!Number.isFinite(generatedAt) || !isState(data.payload)) return null;
    const { incidents, health, tsunamiInfos } = data.payload;
    return { generatedAt, state: { incidents, health, tsunamiInfos } };
  },
  async write(snapshot) {
    // The function updates the row only if this snapshot is newer, so two
    // overlapping refreshes can't roll it back.
    const { data, error } = await getSupabaseAdmin().rpc("save_incidents_snapshot", {
      p_generated_at: new Date(snapshot.generatedAt).toISOString(),
      p_payload: { version: PAYLOAD_VERSION, ...snapshot.state },
    });
    if (error) throw new Error(error.message);
    return data === true;
  },
};

function supabaseConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/** The backend in use (null: no Supabase, e.g. local development). Replaceable in tests. */
export const snapshotStore: { backend: SnapshotBackend | null } = {
  backend: supabaseConfigured() ? supabaseSnapshotBackend : null,
};
