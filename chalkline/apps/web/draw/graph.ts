import type { Shape } from "./Game";
import type { Bounds } from "./hitTest";
import type { Labelled } from "./labels";
import type { Point } from "./renderer";
import { distanceToSegment, insidePolygon, polygonOf } from "./routing.ts";

/**
 * A board read as a diagram: boxes, and the lines and arrows between them,
 * whoever drew them. Pure geometry, like hitTest.ts; text is measured by the
 * `boxOf` the caller passes (Game passes boundsOf).
 */

export type Connector = Extract<Shape, { type: "line" | "arrow" }>;
/** What a line can end on: a box of any kind, a circle or an image. */
export type Attachable = Labelled | Extract<Shape, { type: "image" }>;
export type Words = Extract<Shape, { type: "text" }>;
export type BoxOf = (shape: Shape) => Bounds;
/**
 * A box of any kind, a circle or an image, and what it says: its label, or
 * else the words written inside it. `words` are all the words inside it, and `parent`
 * the innermost box it sits wholly inside (a step in a group), if any.
 */
export type GraphNode = { shape: Attachable; name: string; words: Words[]; parent: string | null };
/**
 * A line or arrow, the ids of the nodes its first and last points sit on
 * (an arrow points from `from` to `to`; a line has no direction), and the
 * words written beside it. An edge has both ends; a loose one lacks one or both.
 * An end on no node may sit on another line or arrow instead, as a message
 * sits on a lifeline: `fromLine` and `toLine` are their ids.
 */
export type GraphEdge = {
  shape: Connector;
  from: string | null;
  to: string | null;
  fromLine: string | null;
  toLine: string | null;
  label: string;
  words: Words[];
};
export type Graph = { nodes: GraphNode[]; edges: GraphEdge[]; loose: GraphEdge[] };

/** How far outside a box an end can stop and still be on it: the AI stops 6px short, a hand stops wherever. */
export const SLACK = 12;
/** How far words can be from a line or arrow and still be its words: the AI writes them 10px away. */
const WORDS_REACH = 20;
/** The grid `nearby` buckets shapes into, and how many of its cells a shape may cover before it's checked every time. */
const CELL = 256;
const MAX_CELLS = 64;

/** Every node, edge and loose line on a board, each in board order, so a board always reads the same. */
export function graphOf(shapes: Shape[], boxOf: BoxOf): Graph {
  const boxes = shapes.filter((s): s is Attachable => s.type === "rect" || s.type === "circle" || s.type === "image");
  const lines = shapes.filter((s): s is Connector => s.type === "line" || s.type === "arrow");
  const grown = (b: Bounds, by: number) => ({ left: b.left - by, top: b.top - by, right: b.right + by, bottom: b.bottom + by });
  const bounds = boxes.map((s) => boxOf(s));
  const boxesNear = nearby(bounds.map((b) => grown(b, SLACK)));
  const linesNear = nearby(lines.map((s) => grown(boxOf(s), WORDS_REACH)));
  const on = (p: Point, slack?: number) =>
    nodeAt(p, boxesNear({ left: p.x, top: p.y, right: p.x, bottom: p.y }).map((i) => boxes[i]!), boxOf, slack);
  // words name the innermost box they're in, or else belong to the line they're beside
  const inside = new Map<string, Words[]>();
  const beside = new Map<string, Words[]>();
  const add = (map: Map<string, Words[]>, id: string, t: Words) => map.set(id, [...(map.get(id) ?? []), t]);
  for (const t of shapes) {
    if (t.type !== "text" || !t.text.trim()) continue;
    const box = boxOf(t);
    const centre = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    const node = on(centre, 0);
    const line = node ? null : lineBeside(box, centre, linesNear(box).map((i) => lines[i]!));
    if (node) add(inside, node.id, t);
    else if (line) add(beside, line.id, t);
  }
  // an end on no node may be within SLACK of another line instead: the nearest, and of two as near the one on top
  const lineAt = (p: Point | undefined, self: Connector): string | null => {
    let best: string | null = null;
    let bestD = SLACK;
    for (const line of p ? linesNear({ left: p.x, top: p.y, right: p.x, bottom: p.y }).map((i) => lines[i]!) : []) {
      if (line === self) continue;
      const d = Math.min(...line.points.slice(1).map((q, i) => distanceToSegment(p!, line.points[i]!, q)));
      if (d <= bestD) [best, bestD] = [line.id, d];
    }
    return best;
  };
  const read = (words: Words[]) => words.map((t) => t.text.trim()).join("\n");
  const inOrder = (words: Words[] = []) => [...words].sort((a, b) => a.y - b.y || a.x - b.x);

  const parentOf = (i: number): string | null => {
    let best: number | null = null;
    for (const j of boxesNear(bounds[i]!)) {
      if (around(bounds[j]!, bounds[i]!) && (best === null || area(bounds[j]!) < area(bounds[best]!))) best = j;
    }
    return best === null ? null : boxes[best]!.id;
  };
  const nodes = boxes.map((shape, i) => {
    const words = inOrder(inside.get(shape.id));
    return { shape, name: (shape.type !== "image" && shape.label?.trim()) || read(words), words, parent: parentOf(i) };
  });
  const edges: GraphEdge[] = [];
  const loose: GraphEdge[] = [];
  for (const shape of lines) {
    const end = (p: Point | undefined) => (p && on(p)?.id) ?? null;
    const words = inOrder(beside.get(shape.id));
    const [from, to] = [end(shape.points[0]), end(shape.points.at(-1))];
    const [fromLine, toLine] = [from ? null : lineAt(shape.points[0], shape), to ? null : lineAt(shape.points.at(-1), shape)];
    const edge = { shape, from, to, fromLine, toLine, label: read(words), words };
    (edge.from && edge.to ? edges : loose).push(edge);
  }
  return { nodes, edges, loose };
}

/**
 * The node a point is on: inside it, or within `slack` of its outline. In a
 * box inside another (a step inside a group) the inner one; otherwise the
 * nearest, and of two as near the one drawn on top.
 */
export function nodeAt(p: Point, nodes: Attachable[], boxOf: BoxOf, slack = SLACK): Attachable | null {
  const near: { node: Attachable; box: Bounds; d: number }[] = [];
  for (const node of nodes) {
    const box = boxOf(node);
    if (p.x < box.left - slack || p.x > box.right + slack || p.y < box.top - slack || p.y > box.bottom + slack) continue;
    const d = distanceTo(node, box, p);
    if (d <= slack) near.push({ node, box, d });
  }
  let best: (typeof near)[number] | null = null;
  for (const n of near) {
    if (near.some((m) => m !== n && around(n.box, m.box))) continue;
    if (!best || n.d <= best.d) best = n;
  }
  return best?.node ?? null;
}

/**
 * Which of `boxes` may meet a box: those sharing a grid cell with it, in
 * board order. Checking every end and every word against every shape took
 * over half a second on a board of 9,000. A box covering too many cells is
 * checked every time instead.
 */
function nearby(boxes: Bounds[]): (box: Bounds) => number[] {
  const cells = new Map<string, number[]>();
  const always: number[] = [];
  const visit = (b: Bounds, each: (cell: string) => void): boolean => {
    const [x0, y0, x1, y1] = [b.left, b.top, b.right, b.bottom].map((v) => Math.floor(v / CELL)) as [number, number, number, number];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_CELLS) return false;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) each(`${x} ${y}`);
    return true;
  };
  boxes.forEach((b, i) => {
    const fits = visit(b, (cell) => {
      const list = cells.get(cell);
      if (list) list.push(i);
      else cells.set(cell, [i]);
    });
    if (!fits) always.push(i);
  });
  return (box) => {
    const found = new Set(always);
    if (!visit(box, (cell) => cells.get(cell)?.forEach((i) => found.add(i)))) return boxes.map((_, i) => i);
    return [...found].sort((a, b) => a - b);
  };
}

const area = (b: Bounds) => (b.right - b.left) * (b.bottom - b.top);
const around = (a: Bounds, b: Bounds) =>
  a.left <= b.left && a.top <= b.top && a.right >= b.right && a.bottom >= b.bottom && area(a) > area(b);

/** How far a point is from a node's outline; 0 inside it. */
function distanceTo(node: Attachable, box: Bounds, p: Point): number {
  if (node.type === "circle") return Math.max(0, Math.hypot(p.x - node.centerX, p.y - node.centerY) - Math.abs(node.radius));
  const corners = node.type === "rect" ? polygonOf(node.kind, box.left, box.top, box.right - box.left, box.bottom - box.top) : null;
  if (!corners) return Math.hypot(Math.max(box.left - p.x, 0, p.x - box.right), Math.max(box.top - p.y, 0, p.y - box.bottom));
  if (insidePolygon(p, corners)) return 0;
  return Math.min(...corners.map((c, i) => distanceToSegment(p, c, corners[(i + 1) % corners.length]!)));
}

/** The line or arrow nearest some words, of those passing within WORDS_REACH of them. */
function lineBeside(box: Bounds, centre: Point, lines: Connector[]): Connector | null {
  const reach = { left: box.left - WORDS_REACH, top: box.top - WORDS_REACH, right: box.right + WORDS_REACH, bottom: box.bottom + WORDS_REACH };
  let best: Connector | null = null;
  let bestD = Infinity;
  for (const line of lines) {
    const runs = line.points.slice(1).map((q, i) => [line.points[i]!, q] as const);
    if (!runs.some(([a, b]) => crosses(a, b, reach))) continue;
    const d = Math.min(...runs.map(([a, b]) => distanceToSegment(centre, a, b)));
    if (d < bestD) [best, bestD] = [line, d];
  }
  return best;
}

/** Whether the segment a-b passes through the box (Liang–Barsky clipping). */
function crosses(a: Point, b: Point, box: Bounds): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let lo = 0;
  let hi = 1;
  for (const [p, q] of [[-dx, a.x - box.left], [dx, box.right - a.x], [-dy, a.y - box.top], [dy, box.bottom - a.y]] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else if (p < 0) lo = Math.max(lo, q / p);
    else hi = Math.min(hi, q / p);
  }
  return lo <= hi;
}
