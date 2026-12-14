/** Strokes as a hand draws them, for the recogniser's tests. Not a test file itself. */

export type Point = { x: number; y: number };

const TURN = Math.PI * 2;
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Points every `step` units along a path, ends included. */
export function dense(path: Point[], step = 3): Point[] {
  const out = [path[0]!];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const pieces = Math.max(1, Math.ceil(apart(a, b) / step));
    for (let k = 1; k <= pieces; k++) out.push(between(a, b, k / pieces));
  }
  return out;
}

/**
 * A path pushed off true the way a hand does it: one slow bow and a faint
 * tremor, never more than `wobble` of `size` away from where it should be.
 */
export function shaky(path: Point[], r: () => number, size: number, wobble = 0.03): Point[] {
  const points = dense(path);
  const reach = (wobble * size * r()) / Math.SQRT2;
  const waves = [
    { a: reach * 0.85, f: 0.5 + r(), px: r() * TURN, py: r() * TURN },
    { a: reach * 0.15, f: 2 + 2 * r(), px: r() * TURN, py: r() * TURN },
  ];
  return points.map((p, i) => {
    const t = i / points.length;
    let [dx, dy] = [0, 0];
    for (const w of waves) {
      dx += w.a * Math.sin(TURN * w.f * t + w.px);
      dy += w.a * Math.sin(TURN * w.f * t + w.py);
    }
    return { x: p.x + dx, y: p.y + dy };
  });
}

/** A polygon with each corner cut by a curve reaching `radius` along both of its sides. */
function rounded(corners: Point[], radius: number): Point[] {
  if (radius <= 0) return corners;
  const out: Point[] = [];
  corners.forEach((corner, i) => {
    const [before, after] = [corners[(i + corners.length - 1) % corners.length]!, corners[(i + 1) % corners.length]!];
    const [a, z] = [between(corner, before, radius / apart(corner, before)), between(corner, after, radius / apart(corner, after))];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6;
      out.push(between(between(a, corner, t), between(corner, z, t), t));
    }
  });
  return out;
}

/**
 * A closed outline as someone draws it: starting anywhere on it, going
 * either way round, its corners a little rounded, stopping just short of
 * where it began or running a little past it, and shaky.
 */
export function drawnLoop(corners: Point[], r: () => number, size: number, { round = 0.1, wobble = 0.03 } = {}): Point[] {
  const sides = corners.map((c, i) => apart(c, corners[(i + 1) % corners.length]!));
  const cut = rounded(corners, round * r() * Math.min(...sides));
  // back to the first corner, and without that corner twice
  const outline = dense([...cut, cut[0]!]).slice(1);
  const ring = r() < 0.5 ? outline : [...outline].reverse();
  const from = Math.floor(r() * ring.length);
  // from 3% short of a full turn to 8% past it
  const count = Math.round(ring.length * (0.97 + r() * 0.11));
  const path = Array.from({ length: count + 1 }, (_, i) => ring[(from + i) % ring.length]!);
  return shaky(path, r, size, wobble);
}

/** The corners of a circle, near enough: 64 points round it. */
export function ring(cx: number, cy: number, rx: number, ry = rx): Point[] {
  return Array.from({ length: 64 }, (_, i) => ({ x: cx + rx * Math.cos((i / 64) * TURN), y: cy + ry * Math.sin((i / 64) * TURN) }));
}

/**
 * An arrow drawn without lifting: a shaft from `from` to `tip`, then `barbs`
 * strokes of the head, each `barb` long and `spread` radians off the shaft,
 * coming back to the tip between them.
 */
export function drawnArrow(from: Point, tip: Point, r: () => number, { barbs = 1, barb = 0.25, spread = 0.5, wobble = 0.03 } = {}): Point[] {
  const length = apart(from, tip);
  const along = Math.atan2(tip.y - from.y, tip.x - from.x);
  const end = (side: number): Point => ({
    x: tip.x - barb * length * Math.cos(along + side * spread),
    y: tip.y - barb * length * Math.sin(along + side * spread),
  });
  const first = r() < 0.5 ? 1 : -1;
  const head = barbs === 1 ? [end(first)] : [end(first), tip, end(-first)];
  // the shaft wobbles; the head is quick and short, so it comes out straight
  return [...shaky([from, tip], r, length, wobble), ...dense([tip, ...head]).slice(1)];
}

/** The same path as a slow mouse reports it: whole pixels, one axis at a time. */
export function stepped(path: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of dense(path, 0.5)) {
    const at = { x: Math.round(p.x), y: Math.round(p.y) };
    const last = out.at(-1);
    if (last && last.x === at.x && last.y === at.y) continue;
    if (last && last.x !== at.x && last.y !== at.y) out.push({ x: at.x, y: last.y });
    out.push(at);
  }
  return out;
}
