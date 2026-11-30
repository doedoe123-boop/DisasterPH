/*
 * "Shade the provinces under a rainfall warning" (Layers panel): on by
 * default, remembered in this browser only. Read with useSyncExternalStore.
 */

const KEY = "disasterph-rain-areas";
const listeners = new Set<() => void>();
/** The choice when storage is unavailable (this visit only). */
let memory: boolean | null = null;

export function getRainAreasPref(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

/** The server renders the default (on). */
export function getRainAreasPrefServer(): boolean {
  return true;
}

export function setRainAreasPref(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // Storage unavailable: the choice lasts for this visit only.
    memory = on;
  }
  listeners.forEach((l) => l());
}


export function subscribeRainAreasPref(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The stored choice, or the in-memory one when storage is unavailable. */
export function readRainAreasPref(): boolean {
  return memory ?? getRainAreasPref();
}
