import { describe, expect, it } from "vitest";
import {
  PHONE_BUTTON_ROW_RIGHT,
  PHONE_CONTROL_COLUMN,
  chipNeedsFit,
  clearAreaOffset,
  createChipFramer,
  mapPadding,
  zoneLabelMaxWidth,
  zonePadding,
} from "@/lib/map-camera";
import { announcePanelOpen, closeWhenOtherOpens } from "@/lib/map-panels";

describe("hazard chips reframe the map only on the resident's pick (QA #8)", () => {
  it("a chip pick is taken once; a data refresh (same count) never moves the camera", () => {
    const framer = createChipFramer();
    expect(framer.take(0)).toBe(false); // page load: no pick yet
    expect(framer.take(1)).toBe(true); // resident picks "Earthquake"
    expect(framer.take(1)).toBe(false); // feed refresh re-runs the effect
    expect(framer.take(1)).toBe(false); // and again
    expect(framer.take(2)).toBe(true); // resident picks another chip
  });

  // Desktop map 1440 x 702, toolbar 52 px.
  const W = 1440, H = 702;
  const pad = mapPadding(W, H, 0, 0, 52);

  it("fits when the events are off screen or half under an edge (the QA's '2' cluster at the bottom)", () => {
    expect(chipNeedsFit([{ x: 700, y: 900 }], W, H, pad)).toBe(true); // below the map
    expect(chipNeedsFit([{ x: 700, y: H - pad.bottom - 10 }], W, H, pad)).toBe(true); // at the bottom edge
  });

  it("leaves the camera alone when any event is well in view, or there are none", () => {
    expect(chipNeedsFit([{ x: 700, y: 900 }, { x: 700, y: 350 }], W, H, pad)).toBe(false);
    expect(chipNeedsFit([], W, H, pad)).toBe(false);
  });

  it("cluster taps and selections centre in the clear area (phone list panel at the bottom)", () => {
    const phone = mapPadding(390, 464, 0, 255, 52);
    const [dx, dy] = clearAreaOffset(phone);
    expect(dx).toBe((phone.left - phone.right) / 2);
    expect(dy).toBeLessThan(-100); // moved up, above the list panel
  });
});

describe("phone danger zones (QA #4, 390 px)", () => {
  it("keeps the button row and the zoom column clear of the circle", () => {
    const p = zonePadding(390, 464, 0, 255, 52);
    expect(p.left).toBeGreaterThanOrEqual(PHONE_BUTTON_ROW_RIGHT);
    expect(p.right).toBeGreaterThanOrEqual(PHONE_CONTROL_COLUMN);
    // Wide maps are unchanged.
    expect(zonePadding(1440, 702, 0, 0, 52).right).toBe(mapPadding(1440, 702, 0, 0, 52).right);
  });

  it("wraps the zone label on phones, one line on wide maps", () => {
    expect(zoneLabelMaxWidth(390)).toBe(12);
    expect(zoneLabelMaxWidth(1440)).toBe(40);
  });
});

describe("Legend and Layers: one panel at a time (QA #6)", () => {
  it("opening one closes the other, never itself", () => {
    const target = new EventTarget();
    const open = { legend: false, layers: false };
    const offLegend = closeWhenOtherOpens("legend", () => (open.legend = false), target);
    const offLayers = closeWhenOtherOpens("layers", () => (open.layers = false), target);

    open.legend = true;
    announcePanelOpen("legend", target);
    expect(open).toEqual({ legend: true, layers: false });

    open.layers = true;
    announcePanelOpen("layers", target);
    expect(open).toEqual({ legend: false, layers: true });

    offLegend();
    offLayers();
    open.legend = true;
    announcePanelOpen("layers", target);
    expect(open.legend).toBe(true); // unsubscribed
  });
});
