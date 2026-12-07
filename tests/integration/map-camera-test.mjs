// Camera rules. Run: npm run test:integration -- map-camera-test.mjs
import assert from "node:assert/strict";
const { mapPadding, isInView, focusZoom, FOCUS_MIN_ZOOM } = await import(new URL(ROOT_URL + "/src/lib/map-camera.ts").href);
const { TERRAIN_PITCH } = await import(new URL(ROOT_URL + "/src/lib/terrain.ts").href);
const ok = (m) => console.log("PASS " + m);

const p = mapPadding(1288, 600);
assert.deepEqual(p, { top: 56, bottom: 56, left: 48, right: 64 });
ok("desktop padding keeps room for the map's own controls only (sidebar sits beside the map, not over it)");

assert.equal(mapPadding(1600, 900, 336).left, 48 + 336);
assert.equal(mapPadding(700, 900, 336).left, 48, "inset ignored when it would leave < 480px");
ok("left inset applied for the focus-mode card only when enough map remains");

assert.deepEqual(mapPadding(390, 380), { top: 28, bottom: 28, left: 24, right: 32 });
ok("small screens use half margins");

assert.equal(isInView({ x: 600, y: 300 }, 1288, 600, p), true);
assert.equal(isInView({ x: 30, y: 300 }, 1288, 600, p), false);
assert.equal(isInView({ x: 600, y: 580 }, 1288, 600, p), false);
assert.equal(isInView({ x: 200, y: 300 }, 1600, 900, mapPadding(1600, 900, 336)), false, "behind the card counts as hidden");
ok("isInView: inside, beside the edge, under the bottom controls, behind the inset card");

assert.equal(focusZoom(5.1), FOCUS_MIN_ZOOM);
assert.equal(focusZoom(9), 9);
ok("selection zoom: modest minimum (6), never zooms out from the resident's view");

assert.ok(TERRAIN_PITCH >= 25 && TERRAIN_PITCH <= 35);
ok(`terrain tilt is ${TERRAIN_PITCH}° (within the 25–35° range to test)`);
console.log("MAP CAMERA TESTS: 6 passed");
