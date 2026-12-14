import { zoomAt, type Camera } from "./camera.ts";
import type { Point } from "./renderer";

/**
 * Touch as arithmetic: what two fingers do to the camera, and whether two
 * presses were a double tap. Pure. Which pointer may act is Game's business.
 */

/** A press that ends within this many screen pixels of where it began never left its spot. */
export const TAP_SLOP = 10;
/** The longest a tap lasts, and the longest gap between the two taps of a double tap, in milliseconds. */
export const TAP_MS = 300;
/** How far apart, in screen pixels, the two taps of a double tap may land. */
export const DOUBLE_TAP_REACH = 24;

/** One press and its release: where on screen, and when in milliseconds. */
export type Press = { from: Point; to: Point; start: number; end: number };

const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = ([a, b]: [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * The camera once two fingers have gone from `before` to `after`, in screen
 * pixels. Zoom follows the distance between them, and the board point that
 * was under their middle stays under it, so two fingers moving together pan.
 */
export function pinch(camera: Camera, before: [Point, Point], after: [Point, Point]): Camera {
  const [was, now] = [apart(...before), apart(...after)];
  const [from, to] = [middle(before), middle(after)];
  // fingers on one spot have no distance to compare, so they only pan
  const zoomed = was > 0 && now > 0 ? zoomAt(camera, from, (camera.zoom * now) / was) : camera;
  return {
    zoom: zoomed.zoom,
    scrollX: zoomed.scrollX + (to.x - from.x) / zoomed.zoom,
    scrollY: zoomed.scrollY + (to.y - from.y) / zoomed.zoom,
  };
}

/** A press short enough and still enough to be a tap. */
export function isTap(press: Press): boolean {
  return press.end - press.start < TAP_MS && apart(press.from, press.to) < TAP_SLOP;
}

/** Two taps, the second soon after the first and close to it. */
export function isDoubleTap(first: Press, second: Press): boolean {
  return (
    isTap(first) &&
    isTap(second) &&
    second.start - first.end <= TAP_MS &&
    apart(first.to, second.from) <= DOUBLE_TAP_REACH
  );
}
