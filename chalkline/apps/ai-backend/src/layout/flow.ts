import { graphlib, layout } from "@dagrejs/dagre";

/**
 * Where a flowchart's nodes go and how its arrows run, from the graph alone.
 * dagre picks the rows and the order within each; the arrows are routed here
 * as right-angled lines through the lanes dagre leaves between nodes. Pure
 * geometry on boxes: drawTools.ts turns it into shapes and cuts each arrow
 * back to the outlines it joins.
 */

export type FlowNode = { id: string; width: number; height: number };
export type FlowEdge = { from: string; to: string; label?: { width: number; height: number } };
export type Point = { x: number; y: number };
export type FlowLayout = {
  /** each node's centre, in whole pixels */
  centres: Map<string, Point>;
  /**
   * each edge's arrow, turning only at right angles. It starts inside its
   * source and ends inside its target, on the line it leaves or enters by,
   * for the caller to cut back to the outlines.
   */
  routes: Point[][];
  /** the centre of each edge's words, beside its arrow */
  labels: (Point | null)[];
};

const NODE_GAP = 50; // between neighbours in a row
const LANE_GAP = 30; // between arrows passing through the same row; 20 let a loop crowd a branch
const ROW_GAP = 80; // between rows; dagre halves it when arrows have words, which get rows of their own
const LABEL_OFFSET = 10; // between an arrow and its words
// shortest run between a row and an arrow turning in the gap beside it: room
// for an arrowhead (10) and the gap before the outline (6), either way up
const STUB = 20;
const TRACK_GAP = 10; // between arrows turning in the same gap
const PORT_CLEARANCE = 8; // between a loop's port and any line through the next row
// each of dagre's alignments keeps different chains straight; the one with the fewest bends wins
const ALIGNS = ["UL", "UR", "DL", "DR", undefined] as const;

type Box = { cx: number; cy: number; w: number; h: number };
type Leg = { x: number; row: number };
type Jog = { gap: number; from: number; to: number; edge: number; leg: number; first: boolean; last: boolean; track: number };

export function layoutFlow(nodes: FlowNode[], edges: FlowEdge[], direction: "down" | "right"): FlowLayout {
  const across = direction === "right";
  // a flow that runs right is laid out running down with every box turned, then turned back,
  // so an arrow's words still sit beside it rather than on it
  const turn = <T extends { width: number; height: number }>(s: T): T => (across ? { ...s, width: s.height, height: s.width } : s);
  let best: (FlowLayout & { bends: number }) | undefined;
  for (const align of ALIGNS) {
    const tried = routed(nodes.map(turn), edges.map((e) => (e.label ? { ...e, label: turn(e.label) } : e)), align);
    if (!best || tried.bends < best.bends) best = tried;
  }
  const { centres, routes, labels } = best!;
  if (!across) return { centres, routes, labels };
  const flip = (p: Point) => ({ x: p.y, y: p.x });
  return {
    centres: new Map([...centres].map(([id, p]) => [id, flip(p)])),
    routes: routes.map((r) => r.map(flip)),
    labels: labels.map((p) => p && flip(p)),
  };
}

function routed(nodes: FlowNode[], edges: FlowEdge[], align: (typeof ALIGNS)[number]): FlowLayout & { bends: number } {
  const g = new graphlib.Graph();
  g.setGraph({ rankdir: "TB", nodesep: NODE_GAP, edgesep: LANE_GAP, ranksep: ROW_GAP, marginx: 0, marginy: 0, ...(align && { align }) });
  g.setDefaultEdgeLabel(() => ({}));
  // graphlib keys plain objects by id, so an id like "__proto__" would break it: it sees only indices
  const key = new Map(nodes.map((n, i) => [n.id, `n${i}`]));
  for (const n of nodes) g.setNode(key.get(n.id)!, { width: n.width, height: n.height });
  for (const e of edges) g.setEdge(key.get(e.from)!, key.get(e.to)!, e.label ? { ...e.label, labelpos: "r", labeloffset: LABEL_OFFSET } : {});
  layout(g);

  // whole pixels from here on, so lines that should meet do. dagre gives every
  // node and lane in a row the same y; `half` is how far the row reaches either side
  const half = new Map<number, number>();
  const reach = (y: number, h: number) => half.set(y, Math.max(half.get(y) ?? 0, h / 2));
  const boxes = new Map<string, Box>();
  for (const n of nodes) {
    const { x, y } = g.node(key.get(n.id)!) as Point;
    const box = { cx: Math.round(x), cy: Math.round(y), w: n.width, h: n.height };
    boxes.set(n.id, box);
    reach(box.cy, box.h);
  }
  const words: (Box | null)[] = [];
  const lanes = edges.map((e) => {
    const d = g.edge(key.get(e.from)!, key.get(e.to)!) as { points: Point[]; x?: number; y?: number };
    const points = d.points.slice(1, -1).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
    for (const p of points) reach(p.y, 0);
    const box = e.label && d.x !== undefined ? { cx: Math.round(d.x), cy: Math.round(d.y!), w: e.label.width, h: e.label.height } : null;
    if (box) reach(box.cy, box.h);
    words.push(box);
    return points;
  });
  const ys = [...half.keys()].sort((a, b) => a - b);
  const rowOf = new Map(ys.map((y, i) => [y, i]));

  // An arrow running down leaves the middle of its source's bottom and enters
  // the middle of its target's top. One looping back up leaves its source's
  // top and enters its target's bottom, off-centre on the side facing its
  // lane: clear of the arrows through the middles, and loops out of a node
  // never share a line with loops into it.
  const middles = lanes.map((points) => points.map((p) => ({ x: p.x, row: rowOf.get(p.y)! })));
  const downs = edges.map((e, i) => {
    const [s, t] = [boxes.get(e.from)!, boxes.get(e.to)!];
    return t.cy > s.cy ? [{ x: s.cx, row: rowOf.get(s.cy)! }, ...middles[i]!, { x: t.cx, row: rowOf.get(t.cy)! }] : null;
  });
  // every x a line passes through each row, so a loop's port can keep clear of
  // them: a loop turning in the same gap as a line at its port's x would have
  // to cross back over it, and the two would share a stretch of line
  const taken = new Map<number, number[]>();
  const take = ({ x, row }: Leg) => taken.set(row, [...(taken.get(row) ?? []), x]);
  downs.forEach((ls) => ls?.forEach(take));
  middles.forEach((m) => m.forEach(take));
  const port = (b: Box, lane: number | undefined, toward: number, row: number, beside: number): Leg => {
    const dir = toward >= b.cx ? 1 : -1;
    const lines = taken.get(beside) ?? [];
    const off = (x: number) => dir * (x - b.cx);
    let x = b.cx + (dir * b.w) / 4;
    // a lane through the node's side is taken straight on, without a turn
    if (lane !== undefined && off(lane) >= b.w / 8 && off(lane) <= b.w / 4 + 16) x = lane;
    else {
      for (const step of [0, 8, -8, 16, -16]) {
        const tried = b.cx + dir * (b.w / 4 + step);
        if (off(tried) >= b.w / 8 && !lines.some((l) => Math.abs(l - tried) < PORT_CLEARANCE)) {
          x = tried;
          break;
        }
      }
    }
    const leg = { x: Math.round(x), row };
    take(leg);
    return leg;
  };
  const legs: Leg[][] = edges.map((e, i) => {
    const down = downs[i];
    if (down) return down;
    const [s, t] = [boxes.get(e.from)!, boxes.get(e.to)!];
    const [rs, rt] = [rowOf.get(s.cy)!, rowOf.get(t.cy)!];
    const m = middles[i]!;
    return [port(s, m[0]?.x, m[0]?.x ?? t.cx, rs, rs - 1), ...m, port(t, m.at(-1)?.x, m.at(-1)?.x ?? s.cx, rt, rt + 1)];
  });

  // An arrow turns across in the gap between two rows. Turns that would run
  // along the same line get tracks of their own, except arrows leaving one
  // node from one point or arriving at one point, which share theirs.
  const jogs: Jog[] = [];
  legs.forEach((ls, edge) => {
    for (let leg = 0; leg + 1 < ls.length; leg++) {
      const [a, b] = [ls[leg]!, ls[leg + 1]!];
      if (a.x !== b.x) {
        jogs.push({ gap: Math.min(a.row, b.row), from: a.x, to: b.x, edge, leg, first: leg === 0, last: leg + 2 === ls.length, track: 0 });
      }
    }
  });
  const lo = (j: Jog) => Math.min(j.from, j.to);
  const hi = (j: Jog) => Math.max(j.from, j.to);
  const together = (p: Jog, q: Jog) =>
    (p.first && q.first && p.from === q.from && edges[p.edge]!.from === edges[q.edge]!.from) ||
    (p.last && q.last && p.to === q.to && edges[p.edge]!.to === edges[q.edge]!.to);
  const apart = (p: Jog, q: Jog) => Math.max(lo(p), lo(q)) >= Math.min(hi(p), hi(q)) + TRACK_GAP;
  // Where one turn carries on up and another carries on down at the same x,
  // the one going up must turn higher, or the two share a stretch of line.
  // Turns are placed in that order, each on the highest track that is free
  // and below every turn that must be above it.
  const ends = (j: Jog): [number, number][] => {
    const down = legs[j.edge]![j.leg]!.row < legs[j.edge]![j.leg + 1]!.row;
    return down ? [[j.from, -1], [j.to, 1]] : [[j.from, 1], [j.to, -1]];
  };
  const above = (p: Jog, q: Jog) => ends(p).some(([x, up]) => up < 0 && ends(q).some(([y, down]) => down > 0 && x === y));
  const byGap = new Map<number, Jog[]>();
  for (const jog of jogs) byGap.set(jog.gap, [...(byGap.get(jog.gap) ?? []), jog]);
  const tracks = new Map<number, number>();
  for (const [gap, inGap] of byGap) {
    const left = [...inGap].sort((p, q) => lo(p) - lo(q) || hi(p) - hi(q));
    const placed: Jog[] = [];
    while (left.length) {
      // the first turn nothing left must be above, or the first left if two arrows truly swap sides
      const next = left.find((j) => !left.some((o) => o !== j && above(o, j))) ?? left[0]!;
      left.splice(left.indexOf(next), 1);
      next.track = Math.max(0, ...placed.filter((o) => above(o, next)).map((o) => o.track + 1));
      while (placed.some((o) => o.track === next.track && !together(o, next) && !apart(o, next))) next.track++;
      placed.push(next);
    }
    tracks.set(gap, Math.max(...placed.map((j) => j.track)) + 1);
  }

  // a gap too small for its tracks grows, moving every row below it down
  const shift: number[] = [];
  let extra = 0;
  ys.forEach((y, row) => {
    if (row > 0) {
      const n = tracks.get(row - 1) ?? 0;
      const room = y - half.get(y)! - (ys[row - 1]! + half.get(ys[row - 1]!)!);
      extra += Math.max(0, Math.ceil((n ? 2 * STUB + (n - 1) * TRACK_GAP : 0) - room));
    }
    shift.push(extra);
  });
  const rowY = (y: number) => y + shift[rowOf.get(y)!]!;
  const trackY = (jog: Jog) => {
    const top = rowY(ys[jog.gap]!) + half.get(ys[jog.gap]!)! + STUB;
    const bottom = rowY(ys[jog.gap + 1]!) - half.get(ys[jog.gap + 1]!)! - STUB;
    const n = tracks.get(jog.gap)!;
    const step = n > 1 ? Math.min(2 * TRACK_GAP, (bottom - top) / (n - 1)) : 0;
    return Math.round((top + bottom) / 2 + (jog.track - (n - 1) / 2) * step);
  };
  const jogAt = new Map(jogs.map((j) => [`${j.edge}:${j.leg}`, j]));

  const routes = legs.map((ls, edge) => {
    const points: Point[] = [{ x: ls[0]!.x, y: rowY(boxes.get(edges[edge]!.from)!.cy) }];
    ls.forEach((a, leg) => {
      const jog = jogAt.get(`${edge}:${leg}`);
      if (jog) points.push({ x: a.x, y: trackY(jog) }, { x: ls[leg + 1]!.x, y: trackY(jog) });
    });
    points.push({ x: ls.at(-1)!.x, y: rowY(boxes.get(edges[edge]!.to)!.cy) });
    return simplified(points);
  });
  return {
    centres: new Map([...boxes].map(([id, b]) => [id, { x: b.cx, y: rowY(b.cy) }])),
    routes,
    labels: words.map((w) => w && { x: w.cx, y: rowY(w.cy) }),
    bends: routes.reduce((n, r) => n + r.length - 2, 0),
  };
}

/** The same path without repeated points or points in the middle of a straight run. */
function simplified(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && last.x === p.x && last.y === p.y) continue;
    const before = out.at(-2);
    if (before && last && ((before.x === last.x && last.x === p.x) || (before.y === last.y && last.y === p.y))) out[out.length - 1] = p;
    else out.push(p);
  }
  return out;
}
