import { test } from "node:test";
import assert from "node:assert/strict";
import { isDoubleTap, isTap, pinch, DOUBLE_TAP_REACH, TAP_MS, TAP_SLOP, type Press } from "../../draw/gesture.ts";
import { MAX_ZOOM, MIN_ZOOM, toWorld, type Camera } from "../../draw/camera.ts";
import { seeded } from "./seeded.ts";

type Point = { x: number; y: number };

const mid = ([a, b]: [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const near = (a: number, b: number, why: string) => assert.ok(Math.abs(a - b) < 1e-6, `${why}: ${a} vs ${b}`);

test("pinch keeps the board point under the fingers' middle under it", () => {
  for (let seed = 1; seed <= 50; seed++) {
    const r = seeded(seed);
    const between = (lo: number, hi: number) => lo + r() * (hi - lo);
    const finger = (): Point => ({ x: between(0, 1200), y: between(0, 800) });
    const camera: Camera = { scrollX: between(-2000, 2000), scrollY: between(-2000, 2000), zoom: between(0.5, 2) };
    const before: [Point, Point] = [finger(), finger()];
    // moved a little, as one event's worth of fingers is: the zoom stays inside its limits
    const after: [Point, Point] = [
      { x: before[0].x + between(-30, 30), y: before[0].y + between(-30, 30) },
      { x: before[1].x + between(-30, 30), y: before[1].y + between(-30, 30) },
    ];
    const next = pinch(camera, before, after);
    const [was, now] = [toWorld(mid(before), camera), toWorld(mid(after), next)];
    near(was.x, now.x, `seed ${seed}, x`);
    near(was.y, now.y, `seed ${seed}, y`);
  }
});

test("pinch follows the distance between the fingers", () => {
  const camera: Camera = { scrollX: 0, scrollY: 0, zoom: 1 };
  const apart = (d: number): [Point, Point] => [{ x: 400 - d / 2, y: 300 }, { x: 400 + d / 2, y: 300 }];
  near(pinch(camera, apart(100), apart(150)).zoom, 1.5, "spread by half");
  near(pinch(camera, apart(100), apart(50)).zoom, 0.5, "closed by half");
});

test("pinch stops at both zoom limits and still pans there", () => {
  const apart = (d: number, x = 400): [Point, Point] => [{ x: x - d / 2, y: 300 }, { x: x + d / 2, y: 300 }];
  const far: Camera = { scrollX: 0, scrollY: 0, zoom: MIN_ZOOM };
  const close: Camera = { scrollX: 0, scrollY: 0, zoom: MAX_ZOOM };
  assert.equal(pinch(far, apart(200), apart(20)).zoom, MIN_ZOOM);
  assert.equal(pinch(close, apart(20), apart(200)).zoom, MAX_ZOOM);
  // at the limit the middle moved 40px right, so the board follows by 40 screen pixels
  near(pinch(close, apart(20), apart(200, 440)).scrollX, 40 / MAX_ZOOM, "pan at the limit");
});

test("fingers that keep their distance only pan", () => {
  const camera: Camera = { scrollX: 10, scrollY: -20, zoom: 2 };
  const before: [Point, Point] = [{ x: 100, y: 100 }, { x: 300, y: 200 }];
  const after: [Point, Point] = [{ x: 160, y: 70 }, { x: 360, y: 170 }];
  const next = pinch(camera, before, after);
  assert.equal(next.zoom, 2);
  near(next.scrollX, 10 + 60 / 2, "x");
  near(next.scrollY, -20 - 30 / 2, "y");
});

test("fingers on one spot don't divide by zero", () => {
  const camera: Camera = { scrollX: 0, scrollY: 0, zoom: 1 };
  const spot: [Point, Point] = [{ x: 50, y: 50 }, { x: 50, y: 50 }];
  const open: [Point, Point] = [{ x: 40, y: 50 }, { x: 60, y: 50 }];
  for (const [from, to] of [[spot, open], [open, spot], [spot, spot]] as const) {
    const next = pinch(camera, from, to);
    assert.deepEqual(next, camera);
  }
});

const press = (x: number, y: number, start: number, lasted = 80, moved = 0): Press => ({
  from: { x, y },
  to: { x: x + moved, y },
  start,
  end: start + lasted,
});

test("a tap is short and stays on its spot", () => {
  assert.ok(isTap(press(100, 100, 0)));
  assert.ok(!isTap(press(100, 100, 0, TAP_MS)), "held too long");
  assert.ok(!isTap(press(100, 100, 0, 80, TAP_SLOP)), "a drag");
  assert.ok(isTap(press(100, 100, 0, 80, TAP_SLOP - 1)), "a wobble");
});

test("a double tap is two taps close in time and place", () => {
  const first = press(100, 100, 0);
  assert.ok(isDoubleTap(first, press(105, 100, 200)));
  const misses: [string, Press, Press][] = [
    ["too slow", first, press(100, 100, first.end + TAP_MS + 1)],
    ["too far", first, press(100 + DOUBLE_TAP_REACH + 1, 100, 200)],
    ["the first was a drag", press(100, 100, 0, 80, 40), press(140, 100, 200)],
    ["the second was a drag", first, press(100, 100, 200, 80, 40)],
    ["the first was a long press", press(100, 100, 0, 500), press(100, 100, 600)],
  ];
  for (const [why, a, b] of misses) assert.ok(!isDoubleTap(a, b), why);
  // right at both edges still counts
  assert.ok(isDoubleTap(first, press(100 + DOUBLE_TAP_REACH, 100, first.end + TAP_MS)));
});
