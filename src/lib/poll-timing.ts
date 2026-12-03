/** Older than this, a server-rendered page was restored (Back, offline cache) rather than just served. */
export const RESTORED_PAGE_MS = 5 * 60_000;

/**
 * How long the browser waits before its first /api/incidents request after
 * a server-rendered page. The server answered from its latest data (the
 * saved snapshot, normally under a minute or two old); asking again at once
 * would only return the same thing, so the first poll comes after the normal
 * interval. A page whose data is older than 5 minutes was restored by Back
 * or from the offline cache, and asks at once.
 */
export function firstPollDelay(generatedAt: string | null | undefined, now: number, pollMs: number): number {
  const at = generatedAt ? Date.parse(generatedAt) : NaN;
  if (!Number.isFinite(at)) return 0;
  return now - at > RESTORED_PAGE_MS ? 0 : pollMs;
}
