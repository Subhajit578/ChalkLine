import type { Point } from "./renderer";
import { distanceToSegment, polygonOf, simplifyStroke, STRAIGHT_THRESHOLD } from "./routing.ts";

/**
 * The smart pencil's eye: whether a freehand stroke is clearly a circle, a
 * box, a diamond, a triangle, a straight line or an arrow. Geometry only, no
 * model. Anything it isn't sure of stays a stroke.
 */

/** What a stroke was read as: a shape's geometry, with no id or colour yet. */
export type Recognised =
  | { type: "circle"; centerX: number; centerY: number; radius: number }
  | { type: "rect"; x: number; y: number; width: number; height: number; kind?: "rhombus" | "triangle" }
  | { type: "line"; points: [Point, Point] }
  | { type: "arrow"; points: [Point, Point] };

/** A closed stroke snaps to an outline it strays from, on average, by less than this share of its box's diagonal. */
export const SNAP_FIT = 0.035;
/** And only when the next best outline fits at least this many times worse: in between, it stays a stroke. */
export const SNAP_MARGIN = 1.3;

/** Screen pixels: nothing smaller across is looked at, so dots and small letters are safe. */
const MIN_SIZE = 24;
/** Screen pixels: the shortest side a closed shape may have, so a line drawn there and back isn't a sliver of a box. */
const MIN_SIDE = 12;
/** Screen pixels: a turn back at the end shorter than this is the hand letting go, not an arrowhead. */
const MIN_HEAD = 10;
/** How many points a closed stroke is compared at. */
const SAMPLES = 64;
/** How many evenly spaced points a stroke is read at. */
const DENSE = 256;

const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function lengthOf(path: Point[]): number {
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += apart(path[i - 1]!, path[i]!);
  return sum;
}

function boxOf(path: Point[]) {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of path) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { left, top, w: right - left, h: bottom - top };
}

/** `count` points evenly spaced along `path`, so a stroke drawn fast or slowly reads the same. */
function resample(path: Point[], count: number): Point[] {
  const step = lengthOf(path) / (count - 1);
  const out = [path[0]!];
  let need = step;
  for (let i = 1; i < path.length && out.length < count - 1; i++) {
    let from = path[i - 1]!;
    const to = path[i]!;
    let left = apart(from, to);
    while (left >= need && out.length < count - 1) {
      const t = need / left;
      from = { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
      out.push(from);
      left -= need;
      need = step;
    }
    need -= left;
  }
  out.push(path.at(-1)!);
  return out;
}

/** How far, on average, the points of `from` are from the path `to`. */
function stray(from: Point[], to: Point[]): number {
  let sum = 0;
  for (const p of from) {
    let nearest = Infinity;
    for (let i = 1; i < to.length; i++) nearest = Math.min(nearest, distanceToSegment(p, to[i - 1]!, to[i]!));
    sum += nearest;
  }
  return sum / from.length;
}

/** Whether a path is one straight run: nearly as short as the line between its ends, and never far off it. */
function straight(path: Point[]): boolean {
  const [a, z] = [path[0]!, path.at(-1)!];
  const chord = apart(a, z);
  if (chord < lengthOf(path) * 0.95) return false;
  return path.every((p) => distanceToSegment(p, a, z) <= chord * 0.05);
}

/** A line's two ends, made exactly level or upright when it's within the arrow tool's threshold of it. */
function squared(a: Point, z: Point, px: number): [Point, Point] {
  if (Math.abs(z.y - a.y) < STRAIGHT_THRESHOLD * px) {
    const y = (a.y + z.y) / 2;
    return [{ x: a.x, y }, { x: z.x, y }];
  }
  if (Math.abs(z.x - a.x) < STRAIGHT_THRESHOLD * px) {
    const x = (a.x + z.x) / 2;
    return [{ x, y: a.y }, { x, y: z.y }];
  }
  return [a, z];
}

/**
 * The stroke as a loop, with any overshoot past its own start cut off, or
 * null when its ends don't meet. People run on a little when they close a
 * shape, so the loop ends at the point nearest the start in the stroke's
 * last third.
 */
function loopOf(stroke: Point[]): Point[] | null {
  const total = lengthOf(stroke);
  let [cut, gap, run] = [stroke.length - 1, Infinity, 0];
  for (let i = 1; i < stroke.length; i++) {
    run += apart(stroke[i - 1]!, stroke[i]!);
    if (run < total * 0.7) continue;
    const d = apart(stroke[i]!, stroke[0]!);
    if (d < gap) [cut, gap] = [i, d];
  }
  const loop = stroke.slice(0, cut + 1);
  const { w, h } = boxOf(loop);
  // a gap as wide as the shape is narrow is an opening, not a slip: a hairpin isn't a thin box
  return gap <= Math.hypot(w, h) * 0.2 && gap <= Math.min(w, h) * 0.5 ? loop : null;
}

/** A closed stroke against the four outlines its box could hold: the best fit, if it's good and clearly the best. */
function closedShape(loop: Point[], px: number, log?: (line: string) => void): Recognised | null {
  const { left, top, w, h } = boxOf(loop);
  if (Math.min(w, h) < MIN_SIDE * px) return null;
  const drawn = resample(loop, SAMPLES);
  const [cx, cy] = [left + w / 2, top + h / 2];
  const radius = drawn.reduce((sum, p) => sum + apart(p, { x: cx, y: cy }), 0) / drawn.length;
  const box = { type: "rect", x: left, y: top, width: w, height: h } as const;
  const ring = Array.from({ length: SAMPLES }, (_, i) => {
    const turn = (i / SAMPLES) * Math.PI * 2;
    return { x: cx + radius * Math.cos(turn), y: cy + radius * Math.sin(turn) };
  });
  const outlines: { found: Recognised; corners: Point[] }[] = [
    { found: box, corners: [{ x: left, y: top }, { x: left + w, y: top }, { x: left + w, y: top + h }, { x: left, y: top + h }] },
    // polygonOf, so the stroke is compared with exactly what would be drawn
    { found: { ...box, kind: "rhombus" }, corners: polygonOf("rhombus", left, top, w, h)! },
    { found: { ...box, kind: "triangle" }, corners: polygonOf("triangle", left, top, w, h)! },
  ];
  // the board has no ellipse, so only a box about as wide as tall can be a circle
  if (w / h >= 0.8 && w / h <= 1.25) outlines.push({ found: { type: "circle", centerX: cx, centerY: cy, radius }, corners: ring });

  const diagonal = Math.hypot(w, h);
  const scored = outlines
    .map(({ found, corners }) => {
      const outline = [...corners, corners[0]!];
      // both ways: the second catches a stroke that traces only part of an outline
      return { found, fit: Math.max(stray(drawn, outline), stray(resample(outline, SAMPLES), drawn)) / diagonal };
    })
    .sort((a, b) => a.fit - b.fit);
  const [best, next] = [scored[0]!, scored[1]!];
  const sure = best.fit < SNAP_FIT && next.fit >= best.fit * SNAP_MARGIN;
  log?.(
    `closed: ${scored.map((s) => `${"kind" in s.found ? s.found.kind : s.found.type} ${s.fit.toFixed(3)}`).join(", ")}` +
      ` -> ${sure ? ("kind" in best.found ? best.found.kind : best.found.type) : "stays a stroke"}`,
  );
  return sure ? best.found : null;
}

/** The shortest an arrowhead may reach back from the tip of a shaft this long, in board units. */
const smallestHead = (shaft: number, px: number) => Math.max(MIN_HEAD * px, shaft * 0.04);

/** An open stroke: a straight line, a straight shaft ending in an arrowhead drawn without lifting, or neither. */
function openShape(stroke: Point[], px: number, log?: (line: string) => void): Recognised | null {
  const start = stroke[0]!;
  // The shaft ends where the stroke first comes back towards its start by
  // more than a slip of the hand. Not at the furthest point of all: a head's
  // second barb starts from the tip again, and may pass it.
  let [tipAt, length] = [0, 0];
  for (let i = 1; i < stroke.length; i++) {
    const d = apart(stroke[i]!, start);
    if (d > length) [tipAt, length] = [i, d];
    else if (length >= MIN_SIZE * px && length - d > smallestHead(length, px) / 2) break;
  }
  const [shaft, tail, tip] = [stroke.slice(0, tipAt + 1), stroke.slice(tipAt), stroke[tipAt]!];
  if (!straight(shaft)) {
    log?.("open: not straight -> stays a stroke");
    return null;
  }
  const reach = tail.reduce((far, p) => Math.max(far, apart(p, tip)), 0);
  if (reach < smallestHead(length, px)) {
    log?.(`open: straight, ${Math.round(length / px)}px -> line`);
    return { type: "line", points: squared(start, tip, px) };
  }
  // an arrowhead stays near the tip, in one to three short runs, the first turning back along the shaft
  const runs = simplifyStroke(tail, reach * 0.2);
  const back = runs[1]!;
  const turn = ((tip.x - start.x) * (back.x - tip.x) + (tip.y - start.y) * (back.y - tip.y)) / (length * apart(tip, back));
  const head = reach <= length * 0.4 && runs.length <= 4 && turn < Math.cos((110 * Math.PI) / 180);
  log?.(
    `open: straight shaft ${Math.round(length / px)}px, then ${runs.length - 1} run(s) reaching ${Math.round(reach / px)}px,` +
      ` turning ${Math.round((Math.acos(Math.max(-1, Math.min(1, turn))) * 180) / Math.PI)} degrees -> ${head ? "arrow" : "stays a stroke"}`,
  );
  return head ? { type: "arrow", points: squared(start, tip, px) } : null;
}

/**
 * What a stroke clearly is, or null to keep it as drawn. `points` are the
 * raw points in board units and `px` is one screen pixel in those units, so
 * the same hand movement reads the same at any zoom. `log` gets one line
 * saying what was measured, for tuning.
 */
export function recognise(points: Point[], px: number, log?: (line: string) => void): Recognised | null {
  // A slow mouse reports a staircase, far longer than the line it follows. A
  // pixel of slack flattens that, and evenly spaced points then make a stroke
  // read the same however fast it was drawn.
  const corners = simplifyStroke(points, px);
  const { w, h } = boxOf(corners);
  if (corners.length < 2 || Math.hypot(w, h) < MIN_SIZE * px) return null;
  const stroke = resample(corners, DENSE);
  const loop = loopOf(stroke);
  return loop ? closedShape(loop, px, log) : openShape(stroke, px, log);
}
