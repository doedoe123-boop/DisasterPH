import { getSupabaseAdmin } from "@/lib/supabase";

/*
 * Which pushes were already sent, so the every-minute cron route sends each
 * one once. Serverless instances keep no memory between calls, so this is
 * stored in Supabase (table push_sent, supabase/004_push_sent.sql). A key is
 * claimed before sending; a concurrent call that loses the insert skips it.
 * Without Supabase (local development) an in-memory set is used.
 */

const globalForSent = globalThis as typeof globalThis & {
  disasterphPushSent?: Set<string>;
};
const memorySent = globalForSent.disasterphPushSent ?? new Set<string>();
globalForSent.disasterphPushSent = memorySent;

function canUseSupabase() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
}

/** True if this call may send the push for `key` (nobody claimed it before). */
export async function claimPushKey(key: string): Promise<boolean> {
  if (!canUseSupabase()) {
    if (memorySent.has(key)) return false;
    memorySent.add(key);
    return true;
  }
  const { error } = await getSupabaseAdmin().from("push_sent").insert({ key });
  if (!error) return true;
  if (error.code === "23505") return false; // already sent (unique key)
  throw new Error(error.message);
}

/** Undo a claim when sending failed before reaching anyone, so the next run retries. */
export async function releasePushKey(key: string): Promise<void> {
  if (!canUseSupabase()) {
    memorySent.delete(key);
    return;
  }
  const { error } = await getSupabaseAdmin().from("push_sent").delete().eq("key", key);
  if (error) throw new Error(error.message);
}
