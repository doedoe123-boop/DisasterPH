import { setSeenProductKeys,
  getTsunamiInfos,
  setTsunamiInfos,
  upsertIncidents,
  replaceSourceIncidents,
  clearSource,
  getIncidents,
  recordFetch,
  exportStore,
  importStore,
  getDataTime,
  setDataTime,
  lastFetchOf,
} from "./store";
import { after } from "next/server";
import type { Incident } from "@/types/incident";
import { fetchEonetEvents } from "./eonet";
import { EQ_MIN_MAGNITUDE, EQ_WINDOW_DAYS, fetchPhivolcsEvents } from "./phivolcs";
import { fetchUsgsEvents } from "./usgs";
import { BULLETIN_STALE_MS, fetchPhivolcsVolcanoes } from "./phivolcs-volcano";
import { enrichQuakesWithBulletins } from "./phivolcs-eq-bulletin";
import { TC_BULLETIN_STALE_MS, fetchPagasaEvents, type SourceFetchResult } from "./pagasa";
import { fetchPagasaRainFlood } from "./pagasa-rain";
import { fetchPhivolcsTsunami, tsunamiIncidents } from "./phivolcs-tsunami";
import { snapshotStore } from "./snapshot";
import { advisoryRecorder } from "@/lib/advisories/recorder";

const PROD = process.env.NODE_ENV === "production";
/** Every source except tsunami information: 3 min in prod, 30 s in dev. */
export const CACHE_TTL_MS = PROD ? 3 * 60_000 : 30_000;
/** PHIVOLCS tsunami page: every minute in production (a warning is time-critical). */
const TSUNAMI_TTL_MS = PROD ? 60_000 : 30_000;
/**
 * A source's fetch time is when its fetch finished, a few seconds after the
 * run started. Allow for that, so a source fetched by one every-minute cron
 * run is due again on the run 3 minutes later, not 4.
 */
const DUE_SLACK_MS = PROD ? 30_000 : 5_000;
/** How long an instance trusts its copy before reading the snapshot again (one small query). */
const SNAPSHOT_RECHECK_MS = 30_000;

/** One source (or group of pages) and how often it is fetched, judged by its last fetch in the snapshot. */
interface SourceJob {
  /** Its status entry, whose last_fetch_at says when it was last fetched. */
  source: string;
  everyMs: number;
  run: () => Promise<void>;
}

const JOBS: SourceJob[] = [
  { source: "PHIVOLCS", everyMs: CACHE_TTL_MS, run: () => ingestEarthquakes() },
  { source: "PHIVOLCS_VOLCANO", everyMs: CACHE_TTL_MS, run: () => ingestVolcanoes() },
  { source: "PAGASA", everyMs: CACHE_TTL_MS, run: () => ingestPagasa() },
  { source: "PAGASA_RAIN", everyMs: CACHE_TTL_MS, run: () => ingestPagasaRain() },
  { source: "EONET", everyMs: CACHE_TTL_MS, run: () => ingestSource("EONET", fetchEonetEvents) },
  { source: "PHIVOLCS_TSUNAMI", everyMs: TSUNAMI_TTL_MS, run: () => ensureFreshTsunami(Date.now(), 0) },
];

/** The sources due for a fetch at `now`, by their last fetch (from the snapshot or this instance). */
export function dueSources(now: number = Date.now()): string[] {
  return JOBS.filter((j) => now - lastFetchOf(j.source) >= j.everyMs - DUE_SLACK_MS).map((j) => j.source);
}

/* ── Snapshot: state shared between serverless instances (snapshot.ts) ── */

type SyncResult = "off" | "ok" | "error";
let lastSyncAt = 0;
let lastSync: SyncResult = "off";
let syncing: Promise<SyncResult> | null = null;
/** True while fetches are writing to the store (a snapshot must not be loaded over them). */
let ingesting = false;

/**
 * Load the saved snapshot into memory if it is newer than what this
 * instance has. "error": it could not be read, so nothing may be saved over
 * it from this instance's (possibly emptier) state.
 */
function syncFromSnapshot(force: boolean): Promise<SyncResult> {
  const backend = snapshotStore.backend;
  if (!backend) return Promise.resolve("off");
  if (syncing) return syncing;
  if (!force && Date.now() - lastSyncAt < SNAPSHOT_RECHECK_MS) return Promise.resolve(lastSync);
  syncing = (async (): Promise<SyncResult> => {
    try {
      const snap = await backend.read();
      if (snap && snap.generatedAt > getDataTime() && !ingesting) {
        importStore(snap.state);
        setDataTime(snap.generatedAt);
      }
      lastSync = "ok";
    } catch (error) {
      console.warn("[snapshot] read failed:", error instanceof Error ? error.message : error);
      lastSync = "error";
    }
    lastSyncAt = Date.now();
    return lastSync;
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

export interface RefreshResult {
  fetched: string[];
  skipped: string[];
  /** true: snapshot saved; false: not saved (a newer one exists, or an error); null: nothing fetched or no snapshot store. */
  saved: boolean | null;
}

let inFlight: Promise<RefreshResult> | null = null;

/**
 * Fetch the sources that are due and save the result as the snapshot. The
 * snapshot is loaded first, so a cold instance carries on from the last
 * known data (a failed fetch keeps it, with its last_success_at) and judges
 * "due" by when each source was really last fetched. One run per instance
 * at a time; later callers join it.
 */
export function refreshDueSources(): Promise<RefreshResult> {
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<RefreshResult> => {
    const sync = await syncFromSnapshot(true);
    const due = new Set(dueSources(Date.now()));
    const jobs = JOBS.filter((j) => due.has(j.source));
    const skipped = JOBS.filter((j) => !due.has(j.source)).map((j) => j.source);
    if (jobs.length === 0) return { fetched: [], skipped, saved: null };
    // Until saved, no snapshot is loaded over what this run fetched.
    ingesting = true;
    const runStart = Date.now();
    try {
      await Promise.allSettled(jobs.map((j) => j.run()));
      const at = Date.now();
      setDataTime(at);
      let saved: boolean | null = null;
      const backend = snapshotStore.backend;
      if (backend && sync === "ok") {
        try {
          saved = await backend.write({ generatedAt: at, state: exportStore() });
        } catch (error) {
          console.warn("[snapshot] save failed:", error instanceof Error ? error.message : error);
          saved = false;
        }
      } else if (backend) {
        console.warn("[snapshot] not saved: the saved snapshot could not be read first");
        saved = false;
      }
      // Advisory versions read in this run (supabase/007). After the snapshot,
      // and never able to change or block it: the recorder logs its own errors.
      await advisoryRecorder.run(runStart, jobs.map((j) => j.source), 3000);
      return { fetched: jobs.map((j) => j.source), skipped, saved };
    } finally {
      ingesting = false;
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Runs a refresh after the response is sent. Replaceable in tests. */
export const backgroundRunner = {
  run(task: () => Promise<void>): void {
    try {
      // after() keeps the function running once the response is sent (Vercel would otherwise freeze it).
      after(task);
    } catch {
      // Outside a request (scripts, tests): just start it.
      void task();
    }
  },
};

let backgroundQueued = false;

function refreshInBackground(): void {
  if (inFlight || backgroundQueued) return;
  backgroundQueued = true;
  backgroundRunner.run(() =>
    refreshDueSources()
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        backgroundQueued = false;
      }),
  );
}

/**
 * Called by pages and API routes before they read the store. Answers from
 * the snapshot at once; the every-minute cron route (/api/cron/refresh)
 * keeps it fresh. Only when the data is older than 3 minutes does a read
 * start a refresh, after the response, once per instance at a time. With no
 * data at all (no snapshot yet, or Supabase unreachable on a cold instance)
 * it fetches the sources and waits, as before.
 */
export async function ensureFreshData(): Promise<void> {
  await syncFromSnapshot(false);
  if (getDataTime() === 0) {
    await refreshDueSources();
    return;
  }
  if (Date.now() - getDataTime() >= CACHE_TTL_MS) refreshInBackground();
}

/** Test helper: forget this instance's refresh and snapshot state. */
export function resetScheduler(): void {
  lastSyncAt = 0;
  lastSync = "off";
  syncing = null;
  inFlight = null;
  backgroundQueued = false;
  ingesting = false;
  tsunamiLast = 0;
  tsunamiInFlight = null;
}

let tsunamiLast = 0;
let tsunamiInFlight: Promise<void> | null = null;

function ensureFreshTsunami(now: number, minAgeMs = TSUNAMI_TTL_MS): Promise<void> {
  if (tsunamiInFlight) return tsunamiInFlight;
  if (now - tsunamiLast < minAgeMs) return Promise.resolve();
  tsunamiInFlight = ingestTsunami().finally(() => {
    tsunamiLast = Date.now();
    tsunamiInFlight = null;
  });
  return tsunamiInFlight;
}

/** Least time between forced checks (the every-minute cron route). */
const TSUNAMI_FORCE_MIN_MS = 20_000;

/**
 * Check PHIVOLCS Tsunami Information now, for the cron route that sends
 * closed-tab pushes. Joins a check already running; at most one forced
 * check per 20 seconds however often the route is called.
 */
export function refreshTsunamiNow(): Promise<void> {
  return ensureFreshTsunami(Date.now(), TSUNAMI_FORCE_MIN_MS);
}

/** PHIVOLCS Tsunami Information; replaceable in tests. */
export const tsunamiFetchers = { page: fetchPhivolcsTsunami };

/**
 * Tsunami warnings and advisories (event type "tsunami", published as
 * "PHIVOLCS", status entry "PHIVOLCS_TSUNAMI"). If the page can't be read,
 * the last known bulletins stay, and still drop off 24 hours after issue.
 */
async function ingestTsunami(): Promise<void> {
  const start = Date.now();
  try {
    const result = await tsunamiFetchers.page();
    setTsunamiInfos(result.infos);
    setSeenProductKeys("PHIVOLCS_TSUNAMI", result.seenKeys ?? []);
    replaceSourceIncidents("PHIVOLCS", result.events, { eventType: "tsunami" });
    recordFetch({
      source: "PHIVOLCS_TSUNAMI",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - start,
      event_count: result.events.length,
      note: result.note,
      ...(result.uncertain && { uncertain: true }),
    });
  } catch (error) {
    replaceSourceIncidents("PHIVOLCS", tsunamiIncidents(getTsunamiInfos()), { eventType: "tsunami" });
    recordFetch({
      source: "PHIVOLCS_TSUNAMI",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

const EQ_WINDOW_MS = EQ_WINDOW_DAYS * 86_400_000;

/** "2026-11" in Philippine Time. */
function phtMonth(ms: number): string {
  return new Date(ms + 8 * 3_600_000).toISOString().slice(0, 7);
}

/** Same quake reported by two agencies: within 2 minutes and ~100 km. */
export function sameQuake(a: Incident, b: Incident): boolean {
  const dt = Math.abs(new Date(a.started_at).getTime() - new Date(b.started_at).getTime());
  if (dt > 120_000) return false;
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h)) <= 100;
}

/**
 * Earthquakes come from PHIVOLCS. If its page cannot be fetched or parsed,
 * the last PHIVOLCS events stay up and the USGS catalogue fills the gap,
 * labelled as USGS, skipping quakes PHIVOLCS already reported. Once PHIVOLCS
 * works again, the USGS records and status are dropped.
 */
/** Earthquake fetchers; replaceable in tests. */
export const earthquakeFetchers = {
  phivolcs: fetchPhivolcsEvents,
  usgs: fetchUsgsEvents,
};

/** PAGASA tropical cyclone bulletins; replaceable in tests. */
export const pagasaFetchers = { bulletin: fetchPagasaEvents };

/**
 * Typhoon events are the set PAGASA currently publishes: a storm that leaves
 * (or a "no active tropical cyclone" page) removes its event. If the page
 * could not be read with confidence, or the fetch failed, the last known
 * storms stay and are re-flagged stale by their bulletin time.
 */
async function ingestPagasa(): Promise<void> {
  const start = Date.now();
  const keepLastKnown = () => {
    const now = Date.now();
    const kept = getIncidents()
      .filter((i) => i.source === "PAGASA" && i.event_type === "typhoon")
      .map((i) => ({
        ...i,
        metadata: { ...i.metadata, bulletin_stale: now - Date.parse(i.updated_at) > TC_BULLETIN_STALE_MS },
      }));
    replaceSourceIncidents("PAGASA", kept, { eventType: "typhoon" });
  };
  try {
    const result = await pagasaFetchers.bulletin();
    if (result.uncertain && result.events.length === 0) keepLastKnown();
    else replaceSourceIncidents("PAGASA", result.events, { eventType: "typhoon" });
    recordFetch({
      source: "PAGASA",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - start,
      event_count: result.events.length,
      note: result.note,
      ...(result.bulletin_state && { bulletin_state: result.bulletin_state }),
      ...(result.uncertain && { uncertain: true }),
    });
  } catch (error) {
    keepLastKnown();
    recordFetch({
      source: "PAGASA",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

/** PAGASA rainfall warnings, rainfall advisories and river basin status; replaceable in tests. */
export const pagasaRainFetchers = { pages: fetchPagasaRainFlood };

/**
 * PAGASA rainfall and flood events (event type "flood", published as
 * "PAGASA"), reported under their own status entry ("PAGASA_RAIN"). They are
 * the set PAGASA currently publishes: a lifted warning removes its event.
 * Parts that could not be read keep their last known events.
 */
async function ingestPagasaRain(): Promise<void> {
  const start = Date.now();
  const previous = getIncidents().filter((i) => i.source === "PAGASA" && i.event_type === "flood");
  try {
    const result = await pagasaRainFetchers.pages(previous);
    setSeenProductKeys("PAGASA_RAIN", result.seenKeys ?? []);
    const kept = previous.filter((i) => typeof i.metadata.part === "string" && result.failedParts.includes(i.metadata.part));
    replaceSourceIncidents("PAGASA", [...result.events, ...kept], { eventType: "flood" });
    recordFetch({
      source: "PAGASA_RAIN",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - start,
      event_count: result.events.length,
      note: result.note,
      ...(result.failedParts.length && { uncertain: true }),
      weather_advisory:
        result.weatherAdvisoryState === "unknown"
          ? undefined
          : result.weatherAdvisory && { number: result.weatherAdvisory.number, url: result.weatherAdvisory.url },
    });
  } catch (error) {
    recordFetch({
      source: "PAGASA_RAIN",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

/** Volcano alert levels; replaceable in tests. */
export const volcanoFetchers = { phivolcs: fetchPhivolcsVolcanoes };

/**
 * PHIVOLCS volcano alert levels, reported under their own status entry
 * ("PHIVOLCS_VOLCANO"). On failure the last known levels stay up; each one
 * shows its bulletin date, so it never looks fresher than it is.
 */
async function ingestVolcanoes(): Promise<void> {
  const start = Date.now();
  try {
    const { events, note, uncertain, seenKeys } = await volcanoFetchers.phivolcs();
    setSeenProductKeys("PHIVOLCS_VOLCANO", seenKeys ?? []);
    replaceSourceIncidents("PHIVOLCS", events, { eventType: "volcano" });
    recordFetch({
      source: "PHIVOLCS_VOLCANO",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - start,
      event_count: events.length,
      note,
      // A bulletin that could not be read: "having problems", not "live".
      ...(uncertain && { uncertain: true }),
    });
  } catch (error) {
    // Keep the last known levels, but let them age: re-flag stale bulletins.
    const now = Date.now();
    const kept = getIncidents()
      .filter((i) => i.source === "PHIVOLCS" && i.event_type === "volcano")
      .map((i) => {
        const date = i.metadata.bulletin_date;
        const issued = typeof date === "string" ? Date.parse(`${date}T00:00:00+08:00`) : NaN;
        const stale = !Number.isFinite(issued) || now - issued > BULLETIN_STALE_MS;
        return { ...i, metadata: { ...i.metadata, bulletin_stale: stale } };
      });
    replaceSourceIncidents("PHIVOLCS", kept, { eventType: "volcano" });
    recordFetch({
      source: "PHIVOLCS_VOLCANO",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

/**
 * Bulletin details this instance already has for the same bulletin (from
 * the saved snapshot or an earlier refresh), merged into freshly listed
 * quakes so a cold instance doesn't read every bulletin again. A revised
 * bulletin has a new URL and is read again.
 */
function withKnownBulletins(listed: Incident[]): Incident[] {
  const known = new Map<string, Incident["metadata"]>();
  for (const i of getIncidents()) {
    const url = i.metadata.bulletin_url;
    if (i.source === "PHIVOLCS" && i.event_type === "earthquake" && i.metadata.eq_bulletin_loaded === true && typeof url === "string") {
      known.set(url, i.metadata);
    }
  }
  return listed.map((i) => {
    const prior = typeof i.metadata.bulletin_url === "string" ? known.get(i.metadata.bulletin_url) : undefined;
    if (!prior) return i;
    const details = Object.fromEntries(Object.entries(prior).filter(([k]) => k.startsWith("eq_")));
    return { ...i, metadata: { ...i.metadata, ...details } };
  });
}

async function ingestEarthquakes(): Promise<void> {
  const start = Date.now();
  try {
    const listed = withKnownBulletins(await earthquakeFetchers.phivolcs());
    // Felt intensities and damage/aftershock expectations for M4+ quakes,
    // from their bulletins (cached; a few new ones per refresh). Never fails
    // the earthquake source: without bulletins the list is shown as it is.
    const events = await enrichQuakesWithBulletins(listed).catch(() => listed);
    const now = Date.now();
    replaceSourceIncidents("PHIVOLCS", events, {
      eventType: "earthquake",
      // The PHIVOLCS page lists only the current month; keep last month's
      // quakes (still within the window) after the month rolls over.
      keep: (inc) => phtMonth(new Date(inc.started_at).getTime()) !== phtMonth(now),
      maxAgeMs: EQ_WINDOW_MS,
    }, now);
    clearSource("USGS");
    recordFetch({
      source: "PHIVOLCS",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - start,
      event_count: events.length,
      note: `${events.length} earthquakes of magnitude ${EQ_MIN_MAGNITUDE.toFixed(1)} or higher in the last ${EQ_WINDOW_DAYS} days (PHIVOLCS).`,
    });
    return;
  } catch (error) {
    recordFetch({
      source: "PHIVOLCS",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }

  const fallbackStart = Date.now();
  try {
    const phivolcs = getIncidents().filter((i) => i.source === "PHIVOLCS");
    const events = (await earthquakeFetchers.usgs()).filter(
      (u) => !phivolcs.some((p) => sameQuake(p, u)),
    );
    replaceSourceIncidents("USGS", events, { eventType: "earthquake", maxAgeMs: EQ_WINDOW_MS });
    recordFetch({
      source: "USGS",
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: Date.now() - fallbackStart,
      event_count: events.length,
      note: "Temporary fallback while PHIVOLCS is unavailable. USGS catalogue, not an official Philippine source.",
    });
  } catch (error) {
    recordFetch({
      source: "USGS",
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - fallbackStart,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}

async function ingestSource(
  name: string,
  fetcher: () => Promise<Incident[] | SourceFetchResult>,
): Promise<void> {
  const start = Date.now();
  try {
    const result = await fetcher();
    const { events, ...extra }: Partial<SourceFetchResult> & { events: Incident[] } =
      Array.isArray(result) ? { events: result } : result;
    const latency = Date.now() - start;
    upsertIncidents(events);
    recordFetch({
      source: name,
      fetched_at: new Date().toISOString(),
      success: true,
      latency_ms: latency,
      event_count: events.length,
      ...(extra.note && { note: extra.note }),
      ...(extra.bulletin_state && { bulletin_state: extra.bulletin_state }),
      ...(extra.uncertain && { uncertain: true }),
    });
  } catch (error) {
    recordFetch({
      source: name,
      fetched_at: new Date().toISOString(),
      success: false,
      latency_ms: Date.now() - start,
      event_count: 0,
      error: error instanceof Error ? error.message : "Unknown error",
    });
  }
}
