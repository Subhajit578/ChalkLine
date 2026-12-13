import type { Shape } from "./Game";
import type { Point } from "./renderer";
import { graphOf, type BoxOf, type Connector, type Words } from "./graph.ts";
import { simplifyStroke, STRAIGHT_THRESHOLD } from "./routing.ts";

/**
 * Lines and arrows that follow what they're on. As a drag, resize or tidy
 * starts, the board is read (graph.ts) for every line or arrow with an end on
 * a box or a line about to move; nothing is stored. An end keeps its spot on
 * its box, and slides along its line, so the messages on a lifeline stay
 * level however their participant moves. The words beside a line keep their
 * side of it and their distance from it, by its longest run. A line (not an
 * arrow, which points at something) hanging from a moving box with nothing
 * at its other end, like a lifeline, comes along whole.
 */

/** Where an end sits on its box: a point of the box's bounds, as fractions of its size, and how far outside it the end stopped. */
type Spot = { node: string; u: number; v: number; gap: Point };
/** Where an end sits on a moving line: the point of it nearest the end, and how far off that point the end stopped. */
type Mark = { line: string; at: Point; gap: Point };
/** A line or arrow as it was, where each end sits on what moves (null for an end that stays), its words, and whether its box carries it whole. */
export type Follower = { shape: Connector; ends: [Spot | Mark | null, Spot | Mark | null]; words: Words[]; carried: boolean };

/** Every line and arrow, not itself among `moving`, with an end on a box, circle, image or line that is; those carried whole first. */
export function followersOf(shapes: Shape[], moving: Set<string>, boxOf: BoxOf): Follower[] {
  if (!shapes.some((s) => moving.has(s.id) && ["rect", "circle", "image", "line", "arrow"].includes(s.type))) return [];
  const graph = graphOf(shapes, boxOf);
  const lines = [...graph.edges, ...graph.loose].filter(({ shape }) => !moving.has(shape.id));
  const boxes = new Map(graph.nodes.map((n) => [n.shape.id, boxOf(n.shape)]));
  const spot = (node: string | null, p: Point): Spot | null => {
    const b = node !== null && moving.has(node) ? boxes.get(node) : undefined;
    if (!b) return null;
    const x = Math.min(Math.max(p.x, b.left), b.right);
    const y = Math.min(Math.max(p.y, b.top), b.bottom);
    const [w, h] = [b.right - b.left, b.bottom - b.top];
    return { node: node!, u: w ? (x - b.left) / w : 0.5, v: h ? (y - b.top) / h : 0.5, gap: { x: p.x - x, y: p.y - y } };
  };
  // on a moving box at one end, and on no box and no line at the other
  const hangs = (on: string | null, off: string | null, offLine: string | null) => on !== null && moving.has(on) && off === null && offLine === null;
  const carried = new Set(
    lines.filter((l) => l.shape.type === "line" && (hangs(l.from, l.to, l.toLine) || hangs(l.to, l.from, l.fromLine))).map((l) => l.shape.id),
  );
  const paths = new Map(
    shapes.flatMap((s) => ((s.type === "line" || s.type === "arrow") && (moving.has(s.id) || carried.has(s.id)) ? [[s.id, s.points] as const] : [])),
  );
  const mark = (line: string | null, p: Point): Mark | null => {
    const path = line === null ? undefined : paths.get(line);
    if (!path) return null;
    const at = nearestOn(path, p);
    return { line: line!, at, gap: { x: p.x - at.x, y: p.y - at.y } };
  };
  return lines
    .map(({ shape, from, to, fromLine, toLine, words }): Follower => {
      const [a, z] = [shape.points[0]!, shape.points.at(-1)!];
      const ends: Follower["ends"] = [spot(from, a) ?? mark(fromLine, a), spot(to, z) ?? mark(toLine, z)];
      return { shape, ends, words: words.filter((t) => !moving.has(t.id)), carried: carried.has(shape.id) };
    })
    .filter(({ ends }) => ends[0] || ends[1])
    .sort((a, b) => Number(b.carried) - Number(a.carried));
}

/**
 * The followers, and their words, once the boxes and lines are where `moved`
 * puts them. Both ends moving alike moves the whole thing; otherwise a
 * slanted straight line or arrow stays straight, and a level, upright or bent
 * one goes at right angles, leaving and arriving the way it did. An end
 * whose box or line isn't in `moved` stays put.
 */
export function follow(followers: Follower[], moved: Shape[], boxOf: BoxOf): Shape[] {
  const now = new Map(moved.map((s) => [s.id, s]));
  const place = (end: Spot | Mark | null, p: Point): Point => {
    const on = end && now.get("node" in end ? end.node : end.line);
    if (!on || !end) return p;
    if ("line" in end) {
      // the nearest point of the line where it is now: moving along itself, a line leaves its ends be
      if (!("points" in on)) return p;
      const at = nearestOn(on.points, end.at);
      return { x: at.x + end.gap.x, y: at.y + end.gap.y };
    }
    const b = boxOf(on);
    return { x: b.left + end.u * (b.right - b.left) + end.gap.x, y: b.top + end.v * (b.bottom - b.top) + end.gap.y };
  };
  return followers.flatMap(({ shape, ends, words, carried }): Shape[] => {
    const old = shape.points;
    const [a, z] = [old[0]!, old.at(-1)!];
    let [start, end] = [place(ends[0], a), place(ends[1], z)];
    // carried: the end on nothing goes the way the end on the box went
    if (carried && ends[0]) end = { x: z.x + start.x - a.x, y: z.y + start.y - a.y };
    else if (carried) start = { x: a.x + end.x - z.x, y: a.y + end.y - z.y };
    const alike = Math.abs(start.x - a.x - (end.x - z.x)) < 1e-6 && Math.abs(start.y - a.y - (end.y - z.y)) < 1e-6;
    // within the arrow tool's threshold of an axis counts as level or upright, as it does when drawing
    const slanted = old.length === 2 && Math.min(Math.abs(z.x - a.x), Math.abs(z.y - a.y)) >= STRAIGHT_THRESHOLD;
    const points = alike
      ? old.map((p) => ({ x: p.x + start.x - a.x, y: p.y + start.y - a.y }))
      : slanted ? [start, end] : elbow(old, start, end);
    const [dx, dy] = [start.x - a.x, start.y - a.y];
    const followed = { ...shape, points };
    // carried ones come first, so the ends on them find where they went
    if (carried) now.set(shape.id, followed);
    return [followed, ...words.map((t) => (alike ? { ...t, x: t.x + dx, y: t.y + dy } : beside(t, old, points, boxOf)))];
  });
}

/**
 * At right angles from `s` to `e`, leaving and arriving along the axes the
 * old path did. Leaving and arriving the same way, the middle run goes at
 * the old path's first turn, so lines sharing a stretch keep sharing it;
 * halfway when that's no longer between the ends, or there was no turn.
 */
function elbow(old: Point[], s: Point, e: Point): Point[] {
  const upright = (a: Point, b: Point) => Math.abs(b.x - a.x) < Math.abs(b.y - a.y);
  const [first, last] = [upright(old[0]!, old[1]!), upright(old.at(-2)!, old.at(-1)!)];
  const turn = old.length > 2 ? old[1]! : null;
  const between = (v: number, p: number, q: number) => (v - p) * (v - q) < 0;
  let points: Point[];
  if (first !== last) points = first ? [s, { x: s.x, y: e.y }, e] : [s, { x: e.x, y: s.y }, e];
  else if (first) {
    const m = turn && between(turn.y, s.y, e.y) ? turn.y : (s.y + e.y) / 2;
    points = [s, { x: s.x, y: m }, { x: e.x, y: m }, e];
  } else {
    const m = turn && between(turn.x, s.x, e.x) ? turn.x : (s.x + e.x) / 2;
    points = [s, { x: m, y: s.y }, { x: m, y: e.y }, e];
  }
  // a run that shrank to nothing, or two in a line, is one point too many
  return simplifyStroke(points, 0.5);
}

type Run = { p: Point; d: Point; length: number };
const runsOf = (points: Point[]): Run[] =>
  points.slice(1).flatMap((q, i) => {
    const p = points[i]!;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    return length ? [{ p, d: { x: (q.x - p.x) / length, y: (q.y - p.y) / length }, length }] : [];
  });
/** The point of a path nearest `p`. */
function nearestOn(points: Point[], p: Point): Point {
  let best = { d: Infinity, at: points[0]! };
  for (const r of runsOf(points)) {
    const t = Math.min(Math.max((p.x - r.p.x) * r.d.x + (p.y - r.p.y) * r.d.y, 0), r.length);
    const at = { x: r.p.x + r.d.x * t, y: r.p.y + r.d.y * t };
    const d = Math.hypot(p.x - at.x, p.y - at.y);
    if (d < best.d) best = { d, at };
  }
  return best.at;
}

/** The way to `side` of a run going `d`: -1 is its left on screen (above a run going right), 1 its right. */
const normal = (d: Point, side: number): Point => ({ x: -d.y * side, y: d.x * side });

/**
 * Words beside a line that changed shape: by its longest run, as far along it
 * as they were along the run they were beside, on the same side of it going
 * the line's way, and as far from it. Moved by the line's middle instead,
 * words beside an upright arrow would land on the level run it turns into.
 */
function beside(t: Words, old: Point[], points: Point[], boxOf: BoxOf): Words {
  const b = boxOf(t);
  const [w, h] = [b.right - b.left, b.bottom - b.top];
  const c = { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
  const reach = (n: Point) => (Math.abs(n.x) * w + Math.abs(n.y) * h) / 2;
  let near: { run: Run; f: number; off: Point } | null = null;
  for (const run of runsOf(old)) {
    const f = Math.min(Math.max(((c.x - run.p.x) * run.d.x + (c.y - run.p.y) * run.d.y) / run.length, 0), 1);
    const off = { x: c.x - run.p.x - run.d.x * run.length * f, y: c.y - run.p.y - run.d.y * run.length * f };
    if (!near || Math.hypot(off.x, off.y) < Math.hypot(near.off.x, near.off.y)) near = { run, f, off };
  }
  const longest = runsOf(points).reduce<Run | null>((l, r) => (!l || r.length > l.length ? r : l), null);
  if (!near || !longest) return t;
  const { run, f, off } = near;
  const side = Math.sign(run.d.x * off.y - run.d.y * off.x) || -1;
  const was = normal(run.d, side);
  const gap = Math.max(4, Math.abs(off.x * was.x + off.y * was.y) - reach(was));
  const n = normal(longest.d, side);
  const away = gap + reach(n);
  const x = longest.p.x + longest.d.x * longest.length * f + n.x * away;
  const y = longest.p.y + longest.d.y * longest.length * f + n.y * away;
  return { ...t, x: t.x + x - c.x, y: t.y + y - c.y };
}
