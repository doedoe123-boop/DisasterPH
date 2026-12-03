import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// EONET is fetched directly by the scheduler; never reach NASA from a test.
vi.mock("@/lib/ingest/eonet", () => ({ fetchEonetEvents: vi.fn(async () => { throw new Error("offline (test)"); }) }));

import { buildIncidentsPayload } from "@/lib/incidents-payload";
import { bulletinFetcher } from "@/lib/ingest/phivolcs-eq-bulletin";
import {
  CACHE_TTL_MS,
  backgroundRunner,
  dueSources,
  earthquakeFetchers,
  ensureFreshData,
  pagasaFetchers,
  pagasaRainFetchers,
  refreshDueSources,
  resetScheduler,
  tsunamiFetchers,
  volcanoFetchers,
} from "@/lib/ingest/scheduler";
import { snapshotStore, type Snapshot, type SnapshotBackend } from "@/lib/ingest/snapshot";
import { getIncidents, resetStore, type StoreState } from "@/lib/ingest/store";
import type { SourceHealthRecord } from "@/lib/ingest/types";
import { firstPollDelay } from "@/lib/poll-timing";
import { statusText } from "@/lib/status-strip";
import { t } from "@/lib/i18n";
import type { Incident } from "@/types/incident";

const T0 = Date.parse("2026-12-03T06:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const offline = async (): Promise<never> => {
  throw new Error("offline (test)");
};

/** A fake Supabase row: same "only newer wins" rule as save_incidents_snapshot. */
function memoryBackend(initial: Snapshot | null) {
  let row = initial ? structuredClone(initial) : null;
  const backend = {
    reads: 0,
    writes: 0,
    failRead: false,
    get row() {
      return row;
    },
    async read() {
      backend.reads++;
      if (backend.failRead) throw new Error("Supabase unreachable (test)");
      return row ? structuredClone(row) : null;
    },
    async write(s: Snapshot) {
      backend.writes++;
      if (row && row.generatedAt >= s.generatedAt) return false;
      row = structuredClone(s);
      return true;
    },
  } satisfies SnapshotBackend & Record<string, unknown>;
  return backend;
}

function health(source: string, lastMs: number, extra: Partial<SourceHealthRecord> = {}): SourceHealthRecord {
  return {
    source,
    status: "healthy",
    last_success_at: iso(lastMs),
    last_fetch_at: iso(lastMs),
    latency_ms: 800,
    consecutive_failures: 0,
    notes: "ok",
    ...extra,
  };
}

const ALL = ["PHIVOLCS", "PHIVOLCS_VOLCANO", "PAGASA", "PAGASA_RAIN", "EONET", "PHIVOLCS_TSUNAMI"];

function state(lastMs: number, incidents: Incident[] = [], extra: Record<string, Partial<SourceHealthRecord>> = {}): StoreState {
  return { incidents, health: ALL.map((s) => health(s, lastMs, extra[s])), tsunamiInfos: [] };
}

const storm: Incident = {
  id: "PAGASA:tc-rosal",
  source: "PAGASA",
  external_id: "tc-rosal",
  event_type: "typhoon",
  title: "Typhoon Rosal — Signal No. 2",
  description: "Tropical Cyclone Bulletin",
  latitude: 14.2,
  longitude: 125.1,
  severity: "warning",
  region: "Bicol",
  started_at: iso(T0 - 30 * 3_600_000),
  updated_at: iso(T0 - 10 * 3_600_000),
  metadata: { tc_name: "Rosal", signal_number: 2, bulletin_stale: false },
};

beforeEach(() => {
  resetStore();
  resetScheduler();
  vi.useFakeTimers({ toFake: ["Date"] });
  earthquakeFetchers.phivolcs = offline;
  earthquakeFetchers.usgs = offline;
  volcanoFetchers.phivolcs = offline;
  pagasaFetchers.bulletin = offline;
  pagasaRainFetchers.pages = offline;
  tsunamiFetchers.page = offline;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  snapshotStore.backend = null;
});

describe("a cold instance starts from the saved snapshot", () => {
  it("keeps a Signal 2 storm (stale-flagged) and its last_success_at when the PAGASA fetch fails", async () => {
    const lastSuccess = T0 - 10 * 60_000;
    const backend = memoryBackend({
      generatedAt: lastSuccess,
      state: state(lastSuccess, [storm], { PAGASA: { bulletin_state: "active", consecutive_failures: 1 } }),
    });
    snapshotStore.backend = backend;
    vi.setSystemTime(T0);

    const result = await refreshDueSources();

    expect(result.fetched).toContain("PAGASA");
    expect(result.saved).toBe(true);
    const saved = backend.row!;
    expect(saved.generatedAt).toBeGreaterThan(lastSuccess);
    const kept = saved.state.incidents.find((i) => i.id === storm.id);
    expect(kept?.metadata.signal_number).toBe(2);
    expect(kept?.metadata.bulletin_stale).toBe(true); // bulletin 10 h old (PAGASA's are 3- to 6-hourly)
    const pagasa = saved.state.health.find((h) => h.source === "PAGASA")!;
    expect(pagasa.last_success_at).toBe(iso(lastSuccess));
    expect(pagasa.consecutive_failures).toBe(2);
    expect(pagasa.last_fetch_at).toBe(iso(T0));
  });

  it("saves nothing when the snapshot could not be read first (never overwrites it with an emptier state)", async () => {
    const backend = memoryBackend({ generatedAt: T0 - 60_000, state: state(T0 - 60_000, [storm]) });
    backend.failRead = true;
    snapshotStore.backend = backend;
    vi.setSystemTime(T0);

    const result = await refreshDueSources();

    expect(result.fetched.length).toBe(ALL.length); // live scrape, as before
    expect(result.saved).toBe(false);
    expect(backend.writes).toBe(0);
    expect(backend.row!.state.incidents.map((i) => i.id)).toEqual([storm.id]);
  });
});

describe("pace: judged by each source's last fetch in the snapshot", () => {
  it("fetches only the sources that are due, then nothing, then everything", async () => {
    // The tsunami page was last fetched 40 s before the others.
    const backend = memoryBackend({ generatedAt: T0, state: state(T0, [], { PHIVOLCS_TSUNAMI: { last_fetch_at: iso(T0 - 40_000) } }) });
    snapshotStore.backend = backend;
    const tsunami = vi.fn(offline);
    tsunamiFetchers.page = tsunami;
    const pagasa = vi.fn(offline);
    pagasaFetchers.bulletin = pagasa;

    vi.setSystemTime(T0 + 1_000);
    const r = await refreshDueSources();
    expect(r.fetched).toEqual(["PHIVOLCS_TSUNAMI"]);
    expect(r.saved).toBe(true);
    expect(tsunami).toHaveBeenCalledTimes(1);
    expect(pagasa).not.toHaveBeenCalled();

    // Just after that run: nothing is due.
    vi.setSystemTime(T0 + 2_000);
    expect(await refreshDueSources()).toMatchObject({ fetched: [], saved: null });
    expect(tsunami).toHaveBeenCalledTimes(1);

    vi.setSystemTime(T0 + CACHE_TTL_MS);
    expect(dueSources()).toEqual(expect.arrayContaining(["PHIVOLCS", "PHIVOLCS_VOLCANO", "PAGASA", "PAGASA_RAIN", "EONET"]));
  });

  it("does not read again an earthquake bulletin whose details are in the snapshot", async () => {
    const quake: Incident = {
      id: "PHIVOLCS:eq-1",
      source: "PHIVOLCS",
      external_id: "eq-1",
      event_type: "earthquake",
      title: "M4.6 — 040 km S 12° W of Balut Island (Davao Occidental)",
      description: "",
      latitude: 5.1,
      longitude: 125.3,
      severity: "advisory",
      region: "Davao",
      started_at: iso(T0 - 3_600_000),
      updated_at: iso(T0 - 3_600_000),
      metadata: { magnitude: 4.6, bulletin_url: "https://earthquake.phivolcs.dost.gov.ph/2026_Earthquake_Information/December/x.html" },
    };
    const enriched = { ...quake, metadata: { ...quake.metadata, eq_bulletin_loaded: true, eq_expecting_damage: false, eq_remarks: "No damage expected." } };
    snapshotStore.backend = memoryBackend({ generatedAt: T0 - 10 * 60_000, state: state(T0 - 10 * 60_000, [enriched]) });
    earthquakeFetchers.phivolcs = async () => [quake];
    const read = vi.spyOn(bulletinFetcher, "fetch");
    vi.setSystemTime(T0);

    await refreshDueSources();

    expect(read).not.toHaveBeenCalled();
    expect(getIncidents().find((i) => i.id === quake.id)?.metadata).toMatchObject({ eq_bulletin_loaded: true, eq_remarks: "No damage expected." });
  });
});

describe("reads answer from the snapshot", () => {
  it("serves a fresh snapshot without fetching anything", async () => {
    const backend = memoryBackend({ generatedAt: T0 - 20_000, state: state(T0 - 20_000, [storm], { PAGASA: { bulletin_state: "active" } }) });
    snapshotStore.backend = backend;
    const run = vi.spyOn(backgroundRunner, "run");
    const pagasa = vi.fn(offline);
    pagasaFetchers.bulletin = pagasa;
    vi.setSystemTime(T0);

    const payload = await buildIncidentsPayload();

    expect(payload.data.map((i) => i.id)).toEqual([storm.id]);
    expect(payload.meta.generated_at).toBe(iso(T0 - 20_000));
    expect(pagasa).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("an old snapshot starts one background refresh, not one per request", async () => {
    snapshotStore.backend = memoryBackend({ generatedAt: T0 - CACHE_TTL_MS - 1_000, state: state(T0 - CACHE_TTL_MS - 1_000) });
    const queued: Array<() => Promise<void>> = [];
    vi.spyOn(backgroundRunner, "run").mockImplementation((task) => void queued.push(task));
    vi.setSystemTime(T0);

    await ensureFreshData();
    await ensureFreshData();
    await ensureFreshData();
    expect(queued).toHaveLength(1);

    await queued[0]();
    await ensureFreshData(); // the refresh finished: data is new again
    expect(queued).toHaveLength(1);
  });

  it("a snapshot 2 hours old says 'unavailable', never 'none'", async () => {
    const twoHoursAgo = T0 - 2 * 3_600_000;
    snapshotStore.backend = memoryBackend({
      generatedAt: twoHoursAgo,
      state: state(twoHoursAgo, [], { PAGASA: { bulletin_state: "none" } }),
    });
    vi.spyOn(backgroundRunner, "run").mockImplementation(() => {});
    vi.setSystemTime(T0);

    const payload = await buildIncidentsPayload();
    const strip = statusText(payload.data, payload.meta.sources, "en", T0);

    expect(strip).toContain("PAGASA unavailable");
    expect(strip).not.toContain("No active tropical cyclone");
    expect(strip).toContain("PAGASA rainfall warnings unavailable");
    expect(strip).toContain("Earthquake data unavailable");
    expect(strip).toContain("Volcano levels unavailable");
    expect(strip).not.toContain("No earthquakes");
    const fil = statusText(payload.data, payload.meta.sources, "fil", T0);
    expect(fil).toContain(t("fil").common.statusStrip.cycloneUnknown);
    expect(fil).not.toContain(t("fil").common.statusStrip.noCyclone);
  });

  it("with no snapshot and Supabase unreachable, falls back to a live scrape and waits for it", async () => {
    const backend = memoryBackend(null);
    backend.failRead = true;
    snapshotStore.backend = backend;
    const pagasa = vi.fn(async () => ({ events: [storm], note: "1 tropical cyclone", bulletin_state: "active" as const }));
    pagasaFetchers.bulletin = pagasa;
    vi.setSystemTime(T0);

    const payload = await buildIncidentsPayload();

    expect(pagasa).toHaveBeenCalledTimes(1);
    expect(payload.data.map((i) => i.id)).toContain(storm.id);
    expect(backend.writes).toBe(0);
  });
});

describe("firstPollDelay", () => {
  const POLL = 60_000;
  it("waits the normal interval after a freshly served page (snapshot up to a few minutes old)", () => {
    expect(firstPollDelay(iso(T0), T0, POLL)).toBe(POLL);
    expect(firstPollDelay(iso(T0 - 90_000), T0, POLL)).toBe(POLL);
    expect(firstPollDelay(iso(T0 - 4 * 60_000), T0, POLL)).toBe(POLL);
    // Browser clock behind the server's.
    expect(firstPollDelay(iso(T0 + 5 * 60_000), T0, POLL)).toBe(POLL);
  });
  it("asks at once for a restored page (Back, offline cache: data over 5 minutes old) or no time", () => {
    expect(firstPollDelay(iso(T0 - 6 * 60_000), T0, POLL)).toBe(0);
    expect(firstPollDelay(iso(T0 - 2 * 3_600_000), T0, POLL)).toBe(0);
    expect(firstPollDelay(null, T0, POLL)).toBe(0);
    expect(firstPollDelay("not a date", T0, POLL)).toBe(0);
  });
});
