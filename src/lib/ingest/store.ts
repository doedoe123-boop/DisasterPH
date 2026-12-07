import type {
  Incident,
  OfficialAdvisory,
  SourceStatus,
} from "@/types/incident";
import type { FetchLog, SourceHealthRecord } from "./types";
import type { TsunamiInfo } from "./phivolcs-tsunami";

/* ── Module-level storage (persists across requests in same process) ── */

const incidents = new Map<string, Incident>();
let fetchLogs: FetchLog[] = [];
const sourceHealth = new Map<string, SourceHealthRecord>();
let lastRefresh = 0;
// PHIVOLCS tsunami information for recently evaluated earthquakes (including
// "no tsunami threat"), shown on the earthquake cards.
let tsunamiInfos: TsunamiInfo[] = [];

export function setTsunamiInfos(infos: TsunamiInfo[]): void {
  tsunamiInfos = infos;
}

export function getTsunamiInfos(): TsunamiInfo[] {
  return tsunamiInfos;
}

const STALE_MS = 5 * 60_000;
const DELAYED_MS = 15 * 60_000;

/* ── Incidents ── */

export function getIncidents(): Incident[] {
  return Array.from(incidents.values()).sort(
    (a, b) =>
      new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
  );
}

export function getIncidentById(id: string): Incident | undefined {
  return incidents.get(id);
}

export function upsertIncidents(batch: Incident[]): number {
  let added = 0;
  for (const inc of batch) {
    const key = `${inc.source}:${inc.external_id}`;
    const existing = incidents.get(key);
    if (
      !existing ||
      new Date(inc.updated_at).getTime() >
        new Date(existing.updated_at).getTime()
    ) {
      incidents.set(key, { ...inc, id: key });
      added++;
    }
  }
  return added;
}

/**
 * Make `batch` the current set for one source. Every record in the batch is
 * written as-is, so revised bulletins (new magnitude or location, same time)
 * replace the earlier version. Records no longer in the batch are dropped,
 * except those passing `keep` (e.g. last month's quakes that fell off a
 * monthly list) — and nothing older than `maxAgeMs` is kept. `eventType`
 * limits this to one kind of event (PHIVOLCS publishes both earthquakes and
 * volcano alert levels).
 */
export function replaceSourceIncidents(
  source: Incident["source"],
  batch: Incident[],
  options: {
    eventType?: Incident["event_type"];
    keep?: (inc: Incident) => boolean;
    maxAgeMs?: number;
  } = {},
  now = Date.now(),
): void {
  const fresh = new Set(batch.map((inc) => `${inc.source}:${inc.external_id}`));
  for (const [key, inc] of incidents) {
    if (inc.source !== source || fresh.has(key)) continue;
    if (options.eventType && inc.event_type !== options.eventType) continue;
    const tooOld =
      options.maxAgeMs !== undefined &&
      now - new Date(inc.started_at).getTime() > options.maxAgeMs;
    if (tooOld || !options.keep?.(inc)) incidents.delete(key);
  }
  for (const inc of batch) {
    const key = `${inc.source}:${inc.external_id}`;
    incidents.set(key, { ...inc, id: key });
  }
}

/** Forget a source entirely (its incidents and its health record). */
export function clearSource(source: Incident["source"]): void {
  for (const [key, inc] of incidents) if (inc.source === source) incidents.delete(key);
  sourceHealth.delete(source);
}

/* ── Fetch logging & source health ── */

export function recordFetch(log: FetchLog): void {
  fetchLogs.push(log);
  if (fetchLogs.length > 100) fetchLogs = fetchLogs.slice(-100);

  const prev: SourceHealthRecord = sourceHealth.get(log.source) ?? {
    source: log.source,
    status: "offline",
    last_success_at: null,
    last_fetch_at: null,
    latency_ms: 0,
    consecutive_failures: 0,
    notes: "Initializing…",
  };

  prev.last_fetch_at = log.fetched_at;
  prev.latency_ms = log.latency_ms;

  if (log.success) {
    prev.last_success_at = log.fetched_at;
    prev.consecutive_failures = 0;
    prev.notes =
      log.note ??
      `Fetched ${log.event_count} event${log.event_count !== 1 ? "s" : ""} successfully.`;
    prev.bulletin_state = log.bulletin_state;
    if (log.weather_advisory !== undefined) prev.weather_advisory = log.weather_advisory;
    const age = Date.now() - new Date(log.fetched_at).getTime();
    prev.status = log.uncertain
      ? "degraded" // reachable, but its content could not be read reliably
      : age < STALE_MS
        ? "healthy"
        : age < DELAYED_MS
          ? "delayed"
          : "degraded";
  } else {
    prev.consecutive_failures++;
    prev.notes = log.error ?? "Fetch failed.";
    prev.bulletin_state = undefined; // a failed fetch tells us nothing about bulletins
    prev.status = prev.consecutive_failures >= 3 ? "offline" : "degraded";
  }

  sourceHealth.set(log.source, prev);
}

export function getSourceHealth(): SourceStatus[] {
  const out: SourceStatus[] = [];

  for (const [, h] of sourceHealth) {
    let status = h.status;
    if (h.last_success_at) {
      const age = Date.now() - new Date(h.last_success_at).getTime();
      if (age > DELAYED_MS && status === "healthy") status = "delayed";
      else if (age > DELAYED_MS * 2) status = "degraded";
    }
    out.push({
      source: h.source as SourceStatus["source"],
      status: (status === "offline"
        ? "degraded"
        : status) as SourceStatus["status"],
      last_fetch_at: h.last_fetch_at ?? new Date().toISOString(),
      last_success_at: h.last_success_at ?? null,
      latency_ms: h.latency_ms,
      notes: h.notes,
      ...(h.bulletin_state && { bulletin_state: h.bulletin_state }),
      ...(h.weather_advisory !== undefined && { weather_advisory: h.weather_advisory }),
    });
  }

  // Guarantee every primary source appears (USGS only appears as a fallback)
  for (const src of ["PAGASA", "PAGASA_RAIN", "PHIVOLCS", "PHIVOLCS_VOLCANO", "PHIVOLCS_TSUNAMI", "EONET"] as const) {
    if (!out.find((s) => s.source === src)) {
      out.push({
        source: src,
        status: "unavailable",
        last_fetch_at: new Date().toISOString(),
        last_success_at: null,
        latency_ms: 0,
        notes: "Awaiting first fetch.",
      });
    }
  }
  return out;
}

/* ── Advisories (derived from PAGASA + PHIVOLCS incidents) ── */

export function getAdvisories(): OfficialAdvisory[] {
  return Array.from(incidents.values())
    .filter((i) => i.source === "PAGASA" || i.source === "PHIVOLCS")
    .sort(
      (a, b) =>
        new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    )
    .slice(0, 20)
    .map((i) => ({
      id: `adv-${i.id}`,
      source: i.source,
      title: i.title,
      summary: i.description,
      severity: i.severity,
      issued_at: i.updated_at,
      url: typeof i.metadata.url === "string" ? i.metadata.url : undefined,
    }));
}

/* ── Snapshot (shared between serverless instances, see snapshot.ts) ── */

/** Everything a fresh instance needs to carry on where the last refresh left off. */
export interface StoreState {
  incidents: Incident[];
  health: SourceHealthRecord[];
  tsunamiInfos: TsunamiInfo[];
}

export function exportStore(): StoreState {
  return {
    incidents: Array.from(incidents.values()),
    health: Array.from(sourceHealth.values()).map((h) => ({ ...h })),
    tsunamiInfos: [...tsunamiInfos],
  };
}

/**
 * Replace the in-memory state with a saved one (incidents, source health
 * with its last_success_at and consecutive_failures, tsunami information),
 * so a failed fetch afterwards keeps the last known data.
 */
export function importStore(state: StoreState): void {
  incidents.clear();
  for (const inc of state.incidents) incidents.set(inc.id, inc);
  sourceHealth.clear();
  for (const h of state.health) sourceHealth.set(h.source, { ...h });
  tsunamiInfos = [...state.tsunamiInfos];
}

/** When the in-memory data was produced (a refresh here, or the snapshot loaded); 0 = nothing yet. */
export function getDataTime(): number {
  return lastRefresh;
}

export function setDataTime(ts: number): void {
  lastRefresh = ts;
}

/** Last fetch time of a source (success or failure), or 0 if never fetched. */
export function lastFetchOf(source: string): number {
  const at = sourceHealth.get(source)?.last_fetch_at;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** Test helper: forget everything. */
/**
 * Products each source's page still shows on its latest successful read,
 * including ones DisasterPH does not display (past its age windows, or with
 * no province matched). Advisory records use them so that only the agency
 * dropping a product ends it (src/lib/advisories/recorder.ts). Not saved in
 * the snapshot: used in the same run that fetched them.
 */
const seenProductKeys = new Map<string, string[]>();

export function setSeenProductKeys(feed: string, keys: string[]): void {
  seenProductKeys.set(feed, [...new Set(keys)]);
}

export function getSeenProductKeys(feed: string): string[] {
  return seenProductKeys.get(feed) ?? [];
}

export function resetStore(): void {
  incidents.clear();
  seenProductKeys.clear();
  sourceHealth.clear();
  fetchLogs = [];
  tsunamiInfos = [];
  lastRefresh = 0;
}

export function getFetchLogs(): FetchLog[] {
  return [...fetchLogs];
}
