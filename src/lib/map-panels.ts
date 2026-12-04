/**
 * The map's Legend and Layers panels overlap, so only one is open at a time:
 * opening one announces it, and the other closes. (They live in different
 * components, so a window event is simpler than lifting their state.)
 */
export type MapPanel = "legend" | "layers";

const OPEN_EVENT = "disasterph:map-panel-open";

/** Call when `panel` opens. */
export function announcePanelOpen(panel: MapPanel, target: EventTarget = window): void {
  target.dispatchEvent(new CustomEvent<MapPanel>(OPEN_EVENT, { detail: panel }));
}

/** Calls `close` whenever a panel other than `panel` opens. Returns the unsubscribe. */
export function closeWhenOtherOpens(panel: MapPanel, close: () => void, target: EventTarget = window): () => void {
  const listener = (e: Event) => {
    if ((e as CustomEvent<MapPanel>).detail !== panel) close();
  };
  target.addEventListener(OPEN_EVENT, listener);
  return () => target.removeEventListener(OPEN_EVENT, listener);
}
