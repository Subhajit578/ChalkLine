import { z } from "zod";
import { MAX_GENERATION_SHAPES } from "@repo/backend-common/generation";
import { SHAPE_DATA } from "@repo/common/protocol";
import type { Tool, ToolCall } from "./types";
import { layoutFlow } from "./layout/flow";
import { layoutTree, treeOf } from "./layout/tree";
import { layoutSequence } from "./layout/sequence";

// the web app's DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE and LINE_HEIGHT, so AI text looks like anyone's;
// copied because the web app depends on no @repo package, and drawTools.test.ts fails if they drift
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_SIZE = 20;
export const LINE_HEIGHT = 1.25;
const TEXT_SIZES = { small: 16, medium: 20, large: 32 } as const;
// the server cannot measure text, so a label's width is estimated from its length
const CHAR_WIDTH = 0.55;
const ARROW_GAP = 6;
// room between a label and its outline: the web app's LABEL_PAD (draw/labels.ts), which lays the words out; drawTools.test.ts checks
export const PAD = 10;
// the band along a group's top that its one-line title needs
const LABEL_ROOM = FONT_SIZE * LINE_HEIGHT + 2 * PAD;
// the web app's outlines, as parts of a shape's width: a parallelogram's slant (routing.ts) and a
// cylinder's cap (renderer.ts); copied for the same reason as the font, and drawTools.test.ts checks them
export const PARALLELOGRAM_SLANT = 0.25;
export const CYLINDER_CAP = 0.15;

/** Most shapes one drawing may hold; whole shapes past it are dropped and counted. */
export const MAX_DRAWN_SHAPES = MAX_GENERATION_SHAPES;

const Coord = z.number().min(-100_000).max(100_000);
const Size = z.number().min(10).max(5000);
const Color = z.enum(["ink", "red", "blue", "green", "amber", "purple"]);
const Point = z.object({ x: Coord, y: Coord });
const Name = z.string().min(1).max(40);
const Id = Name.describe("A short name of your choice, so connect can point at this shape");
const Label = z.string().min(1).max(60).describe("Words written in the middle of the shape");
const FLOW_KINDS = ["step", "decision", "start", "end", "input", "output", "database"] as const;
type FlowKind = (typeof FLOW_KINDS)[number];
// each kind's outline and the box it starts from, before it grows to fit its words
const FLOW_SHAPES: Record<FlowKind, { kind?: "rhombus" | "parallelogram" | "cylinder" | "circle"; w: number; h: number }> = {
  step: { w: 160, h: 70 },
  decision: { kind: "rhombus", w: 180, h: 100 },
  start: { kind: "circle", w: 80, h: 80 },
  end: { kind: "circle", w: 80, h: 80 },
  input: { kind: "parallelogram", w: 180, h: 70 },
  output: { kind: "parallelogram", w: 180, h: 70 },
  database: { kind: "cylinder", w: 140, h: 90 },
};
// a tree's boxes, and a mind map's topic, before they grow to fit their words
const TREE_BOX = { w: 120, h: 50 };
const TOPIC = { kind: "circle", w: 100, h: 100 } as const;
const PARTICIPANT = { w: 120, h: 50 };
// a mind map's main branches each take the next, with everything under them
const BRANCH_COLORS = ["blue", "green", "amber", "purple", "red"] as const;
// words past these are cut short in code: the schema's limits are loose because one call over them would lose the whole chart
const STEP_WORDS = 60;
const EDGE_WORDS = 40;

export const DRAW_TOOLS: Tool[] = [
  {
    name: "add_rect",
    description: "Draw a box. x,y is its top-left corner. kind draws a different outline in the same box.",
    schema: z.object({
      id: Id.optional(),
      x: Coord,
      y: Coord,
      width: Size,
      height: Size,
      color: Color,
      kind: z.enum(["rectangle", "rhombus", "parallelogram", "triangle", "cylinder"]).optional(),
      label: Label.optional(),
    }),
  },
  {
    name: "add_circle",
    description: "Draw a circle. x,y is its centre.",
    schema: z.object({ id: Id.optional(), x: Coord, y: Coord, radius: z.number().min(5).max(2500), color: Color, label: Label.optional() }),
  },
  {
    name: "add_text",
    description: "Write free text such as a title or a note. x,y is its top-left corner.",
    schema: z.object({ x: Coord, y: Coord, text: z.string().min(1).max(200), color: Color, size: z.enum(["small", "medium", "large"]).optional() }),
  },
  {
    name: "connect",
    description: "Draw an arrow from one shape to another, using the ids you gave them. It runs from edge to edge.",
    schema: z.object({
      from: Name,
      to: Name,
      color: Color,
      label: z.string().min(1).max(40).describe("A word or two written beside the arrow, such as Yes or No").optional(),
    }),
  },
  {
    name: "add_arrow",
    description: "Draw a straight arrow from one point to another.",
    schema: z.object({ from: Point, to: Point, color: Color }),
  },
  {
    name: "flowchart",
    description: "Draw a whole flowchart in one call: its steps and the arrows between them. The app sizes, places and routes everything.",
    schema: z.object({
      direction: z.enum(["down", "right"]).optional().describe("The way the flow runs; down unless the user asks otherwise"),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so edges can point at this step"),
            label: z.string().min(1).max(200).describe("A few words written inside it"),
            kind: z.enum(FLOW_KINDS).optional().describe("step unless it is one of the others"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(200),
      edges: z
        .array(
          z.object({
            from: z.string().min(1).max(100),
            to: z.string().min(1).max(100),
            label: z.string().min(1).max(100).optional().describe("A word or two beside the arrow, such as Yes or No"),
          })
        )
        .max(400)
        .optional(),
    }),
  },
  {
    name: "tree",
    description: "Draw a whole org chart or mind map in one call: each node and the node it hangs from. The app sizes, places and joins everything.",
    schema: z.object({
      style: z.enum(["org", "mind"]).describe("org for an org chart or any hierarchy drawn top-down; mind for a mind map around one topic"),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so other nodes can name this one as their parent"),
            label: z.string().min(1).max(200).describe("A few words written inside it"),
            parent: z.string().min(1).max(100).optional().describe("The id of the node it hangs from; left out only for the top node, or a mind map's topic"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(200),
    }),
  },
  {
    name: "sequence",
    description: "Draw a whole sequence diagram in one call: who takes part, left to right, and the messages between them in order. The app sizes, places and draws everything.",
    schema: z.object({
      participants: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so messages can name this participant"),
            label: z.string().min(1).max(200).describe("Its name, written in its box"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(100),
      messages: z
        .array(
          z.object({
            from: z.string().min(1).max(100),
            to: z.string().min(1).max(100).describe("The same as from for a message to itself"),
            label: z.string().min(1).max(200).optional().describe("A few words written above the arrow"),
            reply: z.boolean().optional().describe("true for a reply or return, drawn dashed"),
          })
        )
        .max(400)
        .optional(),
    }),
  },
];

export type NewShape = { type: string; data: Record<string, unknown> };
type Outline = "box" | "diamond" | "slant" | "circle";
type Placed = { cx: number; cy: number; hw: number; hh: number; outline: Outline };
/** A shape once its label fits, and its half-size as drawn; a group (a plain box drawn around others) keeps `band` along its top for its label. */
type Box = Placed & { drawn: { hw: number; hh: number }; group?: { band: number } };
type Point = { x: number; y: number };

const round = (n: number) => Math.round(n);
// whole pixels, as the browser stores shapes: the ticket binds how each shape looks, so it must be sent as it will be kept
const rounded = (v: unknown): unknown =>
  typeof v === "number"
    ? round(v)
    : Array.isArray(v)
      ? v.map(rounded)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)]))
        : v;

const textWidth = (text: string, fontSize = FONT_SIZE) => text.length * fontSize * CHAR_WIDTH;
/** A label's words: its widest line, and a line's height for each, since the browser keeps line breaks (draw/labels.ts). */
function wordsOf(label: string): { w: number; h: number } {
  const lines = label.split("\n");
  return { w: Math.max(...lines.map((line) => textWidth(line))), h: lines.length * FONT_SIZE * LINE_HEIGHT };
}

function labelText(cx: number, cy: number, text: string): NewShape {
  const { w, h } = wordsOf(text);
  return {
    type: "text",
    data: { x: round(cx - w / 2), y: round(cy - h / 2), text, fontSize: FONT_SIZE, fontFamily: FONT, color: "ink" },
  };
}

/** The box a shape needs for its label to sit inside its outline; never smaller than the model drew it. */
function fitted(kind: string | undefined, w: number, h: number, label: string | undefined): { w: number; h: number } {
  if (label === undefined) return { w, h };
  const words = wordsOf(label);
  const tw = words.w + 2 * PAD;
  const th = words.h + 2 * PAD;
  // a rhombus narrows away from its middle, so it grows both ways, keeping its shape
  const grown = (k: number) => (k > 1 ? { w: w * k, h: h * k } : { w, h });
  if (kind === "rhombus") return grown(tw / w + th / h);
  // a triangle's label sits at its centroid, where it is two thirds as wide as its base
  if (kind === "triangle") return grown(Math.max((1.5 * tw) / w + (0.75 * th) / h, (1.5 * th) / h));
  const height = Math.max(h, th);
  // the slanted sides come in furthest at the label's top and bottom corners
  if (kind === "parallelogram") return { w: Math.max(w, tw / (1 - PARALLELOGRAM_SLANT * (1 + words.h / height))), h: height };
  // a cylinder's label sits on its front, below the top cap's rim
  if (kind === "cylinder") return { w: Math.max(w, tw), h: Math.max(h, th + 2 * CYLINDER_CAP * Math.max(w, tw)) };
  return { w: Math.max(w, tw), h: height };
}

/** A shape moved, in whole pixels. */
function moved({ type, data }: NewShape, dx: number, dy: number): NewShape {
  const d = data as any;
  if (type === "circle") return { type, data: { ...d, centerX: round(d.centerX + dx), centerY: round(d.centerY + dy) } };
  return { type, data: { ...d, x: round(d.x + dx), y: round(d.y + dy) } };
}

/** b was drawn inside a. */
const holds = (a: Box, b: Box) =>
  a !== b && Math.abs(a.cx - b.cx) + b.drawn.hw <= a.drawn.hw && Math.abs(a.cy - b.cy) + b.drawn.hh <= a.drawn.hh;

/**
 * How far whatever is at a position moves along one axis, so the gaps and
 * group margins the model drew survive shapes growing. Never less further
 * along, so rows and columns stay lined up.
 */
function stretch(boxes: Box[], axis: "x" | "y", labelled: { from: Box; to: Box; label: string }[]): (at: number) => number {
  const along = axis === "x";
  const c = (b: Box) => (along ? b.cx : b.cy);
  const half = (b: Box) => (along ? b.hw : b.hh);
  const drawn = (b: Box) => (along ? b.drawn.hw : b.drawn.hh);
  const grow = (b: Box) => half(b) - drawn(b);
  const start = (b: Box) => (b.group ? c(b) - half(b) : c(b));
  const end = (b: Box) => (b.group ? c(b) + half(b) : c(b));
  // grown, they overlap on the other axis, so along this one they would collide
  const level = (a: Box, b: Box) => (along ? Math.abs(a.cy - b.cy) < a.hh + b.hh : Math.abs(a.cx - b.cx) < a.hw + b.hw);

  // `to` must move at least `by` further than `from`
  const needs = new Map<number, { from: number; by: number }[]>();
  const need = (from: number, to: number, by: number) => {
    if (by <= 0 || to <= from) return;
    if (needs.has(to)) needs.get(to)!.push({ from, by });
    else needs.set(to, [{ from, by }]);
  };
  for (const a of boxes) {
    for (const b of boxes) {
      if (c(b) - drawn(b) >= c(a) + drawn(a) && level(a, b)) need(end(a), start(b), grow(a) + grow(b));
      if (a.group && holds(a, b)) {
        const margin = c(b) - drawn(b) - (c(a) - drawn(a));
        need(start(a), start(b), Math.max(0, (along ? 0 : a.group.band) - margin) + grow(b) - grow(a));
        need(end(b), end(a), grow(b) - grow(a));
      }
    }
  }
  // an arrow's words need room between its two shapes: their width across a row, their height down a column
  for (const { from, to, label } of labelled) {
    const [a, b] = c(from) <= c(to) ? [from, to] : [to, from];
    const gap = c(b) - drawn(b) - (c(a) + drawn(a));
    const words = wordsOf(label);
    const room = (along ? words.w : words.h) + 2 * PAD;
    if (gap >= 0 && level(a, b)) need(end(a), start(b), grow(a) + grow(b) + room - gap);
  }
  const points = [...new Set(boxes.flatMap((b) => [start(b), end(b)]))].sort((p, q) => p - q);
  const shift = new Map<number, number>();
  let last = 0;
  for (const p of points) {
    for (const n of needs.get(p) ?? []) last = Math.max(last, shift.get(n.from)! + n.by);
    shift.set(p, last);
  }
  return (at) => {
    let moved = 0;
    for (const p of points) {
      if (p > at) break;
      moved = shift.get(p)!;
    }
    return moved;
  };
}

/** The corners of an outline that has them, clockwise from the top left. */
function cornersOf({ cx, cy, hw, hh, outline }: Placed): [number, number][] {
  if (outline === "diamond") return [[cx, cy - hh], [cx + hw, cy], [cx, cy + hh], [cx - hw, cy]];
  // a parallelogram's sides lean right going up
  const s = outline === "slant" ? 2 * hw * PARALLELOGRAM_SLANT : 0;
  return [[cx - hw + s, cy - hh], [cx + hw, cy - hh], [cx + hw - s, cy + hh], [cx - hw, cy + hh]];
}

/** How far along the line from p, a point inside a shape (0), toward p + (dx, dy) (1) its outline is crossed. */
function exitAt(at: Placed, dx: number, dy: number, p: Point = { x: at.cx, y: at.cy }): number {
  const [ox, oy] = [p.x - at.cx, p.y - at.cy];
  if (at.outline === "circle") {
    // where |o + t d| is the radius
    const [a, b, c] = [dx * dx + dy * dy, ox * dx + oy * dy, ox * ox + oy * oy - at.hw * at.hw];
    return (-b + Math.sqrt(b * b - a * c)) / a;
  }
  const corners = cornersOf(at);
  let t = Infinity;
  corners.forEach(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!;
    // where p + t d meets the side a + u (b - a), 0 <= u <= 1
    const [ex, ey] = [bx - ax, by - ay];
    const cross = dx * ey - dy * ex;
    if (cross === 0) return;
    const along = ((ax - p.x) * ey - (ay - p.y) * ex) / cross;
    const u = ((ax - p.x) * dy - (ay - p.y) * dx) / cross;
    if (along > 0 && u >= 0 && u <= 1) t = Math.min(t, along);
  });
  return t;
}

function connector(from: Placed, to: Placed, color: string): NewShape | null {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const gap = ARROW_GAP / length;
  const start = exitAt(from, dx, dy) + gap;
  const end = 1 - exitAt(to, -dx, -dy) - gap;
  // the shapes overlap: there is no gap between them for an arrow to cross
  if (end <= start) return null;
  const at = (t: number) => ({ x: round(from.cx + dx * t), y: round(from.cy + dy * t) });
  return { type: "arrow", data: { points: [at(start), at(end)], color } };
}

/** An arrow's words beside its middle: above it if it runs across, right of it if it runs down, clear of its head. */
function arrowLabel({ data }: NewShape, text: string): NewShape {
  const [p, q] = data.points as [Point, Point];
  // an arrow under a pixel long rounds to a point
  const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  let nx = (p.y - q.y) / length;
  let ny = (q.x - p.x) / length;
  if (Math.abs(ny) >= Math.abs(nx) ? ny > 0 : nx < 0) [nx, ny] = [-nx, -ny];
  const { w, h } = wordsOf(text);
  const away = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + PAD;
  return labelText((p.x + q.x) / 2 + nx * away, (p.y + q.y) / 2 + ny * away, text);
}

/**
 * Draw's stop rule: every shape given an id has an arrow, so nothing is left
 * to connect. A model that drew its boxes and is waiting to connect them gets
 * another round; one that did it all at once costs only the one.
 */
export function allConnected(calls: ToolCall[]): boolean {
  // a diagram is whole in one call
  if (calls.some((c) => Object.hasOwn(DIAGRAMS, c.name))) return true;
  const named = new Set<unknown>();
  const joined = new Set<unknown>();
  for (const { name, args } of calls) {
    const a = (args ?? {}) as Record<string, unknown>;
    if (name === "connect") joined.add(a.from).add(a.to);
    else if (a.id !== undefined) named.add(a.id);
  }
  return [...named].every((id) => joined.has(id));
}

const isStorable = (shape: NewShape) => SHAPE_DATA[shape.type as keyof typeof SHAPE_DATA]?.safeParse(shape.data).success === true;

/** How many units, in order, fit in one drawing with the joins each completes; each number counts the shapes it makes. */
function fits(units: number[], joins: number[][]): number {
  let used = 0;
  for (let i = 0; i < units.length; i++) {
    used += units[i]! + joins[i]!.reduce((sum, n) => sum + n, 0);
    if (used > MAX_DRAWN_SHAPES) return i;
  }
  return units.length;
}

/** At most `max` characters, counted so an emoji is never split, with an ellipsis if cut. */
function short(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join("") + "…";
}

const even = (n: number) => 2 * Math.ceil(n / 2);

/** The diameter a circle needs for its words to sit inside it. */
function circleFor(label: string): number {
  const words = wordsOf(label);
  return Math.hypot(words.w + 2 * PAD, words.h + 2 * PAD);
}

/** A laid-out shape's size: its look's box, grown until its words fit, even so its centre lands on a whole pixel. */
function sized(look: { kind?: string; w: number; h: number }, label: string): { w: number; h: number } {
  if (look.kind === "circle") {
    const d = even(Math.max(look.w, circleFor(label)));
    return { w: d, h: d };
  }
  const fit = fitted(look.kind, look.w, look.h, label);
  return { w: even(fit.w), h: even(fit.h) };
}

/** A laid-out arrow or line, which starts and ends inside its shapes, cut back to `gap` short of each outline. */
function clipped(route: Point[], from: Placed, to: Placed, gap = ARROW_GAP): Point[] {
  const cut = (p: Point, q: Point, at: Placed) => {
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const t = exitAt(at, dx, dy, p) + gap / Math.hypot(dx, dy);
    return { x: round(p.x + dx * t), y: round(p.y + dy * t) };
  };
  const points = [...route];
  points[0] = cut(route[0]!, route[1]!, from);
  points[points.length - 1] = cut(route.at(-1)!, points.at(-2)!, to);
  return points;
}

type Flowchart = {
  direction?: "down" | "right";
  nodes: { id: string; label: string; kind?: FlowKind; color?: string }[];
  edges?: { from: string; to: string; label?: string }[];
};

/**
 * A flowchart call → its shapes. Each step is sized for its words,
 * layout/flow.ts places the steps and routes the arrows, and each arrow is
 * cut back to the outlines it joins. A repeated id, an edge to an unknown
 * step, from a step to itself or repeating another draws nothing and is
 * counted, as are whole steps past MAX_DRAWN_SHAPES with their edges.
 */
function flowchartShapes({ direction = "down", nodes, edges = [] }: Flowchart): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const index = new Map<string, number>();
  const steps: Flowchart["nodes"] = [];
  for (const n of nodes) {
    if (index.has(n.id)) dropped++;
    else index.set(n.id, steps.push(n) - 1);
  }
  // each edge waits for the later of its two steps, like a connect
  const links: { from: string; to: string; label?: string; at: number }[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    const [a, b] = [index.get(e.from), index.get(e.to)];
    const key = JSON.stringify([e.from, e.to]);
    if (a === undefined || b === undefined || a === b || seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    links.push({ from: e.from, to: e.to, ...(e.label !== undefined && { label: short(e.label, EDGE_WORDS) }), at: Math.max(a, b) });
  }
  const costs: number[][] = steps.map(() => []);
  for (const e of links) costs[e.at]!.push(e.label === undefined ? 1 : 2);
  const kept = fits(steps.map(() => 1), costs);
  const shown = links.filter((e) => e.at < kept);
  dropped += steps.length - kept + links.length - shown.length;

  const placed = steps.slice(0, kept).map((n) => {
    const kind = n.kind ?? "step";
    const label = short(n.label, STEP_WORDS);
    return { ...n, kind, label, ...sized(FLOW_SHAPES[kind], label) };
  });
  const out = layoutFlow(
    placed.map((n) => ({ id: n.id, width: n.w, height: n.h })),
    shown.map((e) => {
      const words = e.label === undefined ? undefined : wordsOf(e.label);
      return { from: e.from, to: e.to, ...(words && { label: { width: words.w, height: words.h } }) };
    }),
    direction
  );

  const at = new Map<string, Placed>();
  const shapes: NewShape[] = placed.map((n) => {
    const { x: cx, y: cy } = out.centres.get(n.id)!;
    const { kind } = FLOW_SHAPES[n.kind];
    const color = n.color ?? "ink";
    at.set(n.id, { cx, cy, hw: n.w / 2, hh: n.h / 2, outline: kind === "circle" ? "circle" : kind === "rhombus" ? "diamond" : kind === "parallelogram" ? "slant" : "box" });
    if (kind === "circle") return { type: "circle", data: { centerX: cx, centerY: cy, radius: n.w / 2, color, label: n.label } };
    return { type: "rect", data: { x: cx - n.w / 2, y: cy - n.h / 2, width: n.w, height: n.h, color, ...(kind && { kind }), label: n.label } };
  });
  const arrows = shown.flatMap((e, i): NewShape[] => {
    const arrow = { type: "arrow", data: { points: clipped(out.routes[i]!, at.get(e.from)!, at.get(e.to)!), color: "ink" } };
    const words = out.labels[i];
    return words && e.label !== undefined ? [arrow, labelText(words.x, words.y, e.label)] : [arrow];
  });
  const drawn = [...shapes, ...arrows];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

type Tree = { style: "org" | "mind"; nodes: { id: string; label: string; parent?: string; color?: string }[] };

/**
 * A tree call → its shapes. treeOf makes one tree of whatever was sent, so
 * only a repeated id is dropped; past MAX_DRAWN_SHAPES the deepest nodes go
 * first, each with its line, so what is kept still hangs together.
 * layout/tree.ts places the boxes and runs each line, which is cut to meet
 * the outlines it joins. A mind map's topic is a circle and each main branch
 * takes a colour; the lines out of the topic share one stem, so they stay ink.
 */
function treeShapes({ style, nodes }: Tree): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const ids = new Set<string>();
  const unique: Tree["nodes"] = [];
  for (const n of nodes) {
    if (ids.has(n.id)) dropped++;
    else ids.add(n.id), unique.push(n);
  }
  const { order, parent } = treeOf(unique);
  // breadth first, so each node comes after its parent, with the line up to it
  const kept = fits(order.map(() => 1), order.map((i) => (parent[i] === null ? [] : [1])));
  dropped += order.length - kept;
  const mind = style === "mind";
  const index = new Map(order.slice(0, kept).map((i, k) => [i, k]));
  const placed = order.slice(0, kept).map((i, k) => {
    const n = unique[i]!;
    const label = short(n.label, STEP_WORDS);
    const up = parent[i] === null ? null : index.get(parent[i]!)!;
    return { ...n, label, up, ...sized(mind && k === 0 ? TOPIC : TREE_BOX, label) };
  });
  // which main branch each node is on, -1 for the root
  const branch: number[] = [];
  let mains = 0;
  for (const n of placed) branch.push(n.up === null ? -1 : n.up === 0 ? mains++ : branch[n.up]!);
  const out = layoutTree(placed.map((n) => ({ id: n.id, width: n.w, height: n.h })), placed.map((n) => n.up), style);

  const ink = (k: number) => (mind && branch[k]! >= 0 ? BRANCH_COLORS[branch[k]! % BRANCH_COLORS.length]! : "ink");
  const at: Placed[] = [];
  const boxes: NewShape[] = placed.map((n, k) => {
    const { x: cx, y: cy } = out.centres.get(n.id)!;
    const circle = mind && k === 0;
    at.push({ cx, cy, hw: n.w / 2, hh: n.h / 2, outline: circle ? "circle" : "box" });
    const color = n.color ?? ink(k);
    if (circle) return { type: "circle", data: { centerX: cx, centerY: cy, radius: n.w / 2, color, label: n.label } };
    return { type: "rect", data: { x: cx - n.w / 2, y: cy - n.h / 2, width: n.w, height: n.h, color, label: n.label } };
  });
  const lines = placed.flatMap((n, k): NewShape[] =>
    n.up === null ? [] : [{ type: "line", data: { points: clipped(out.routes[k]!, at[n.up]!, at[k]!, 0), color: n.up === 0 ? "ink" : ink(k) } }]
  );
  const drawn = [...boxes, ...lines];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

type Sequence = {
  participants: { id: string; label: string; color?: string }[];
  messages?: { from: string; to: string; label?: string; reply?: boolean }[];
};

/**
 * A sequence call → its shapes: each participant a box with a dashed
 * lifeline under it, each message an arrow (dashed for a reply) with its
 * words above it, as layout/sequence.ts places them. A repeated participant
 * or a message naming an unknown one draws nothing and is counted, as is
 * whatever is past MAX_DRAWN_SHAPES: every participant first, then the
 * messages in order.
 */
function sequenceShapes({ participants, messages = [] }: Sequence): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const index = new Map<string, number>();
  const people: Sequence["participants"] = [];
  for (const p of participants) {
    if (index.has(p.id)) dropped++;
    else index.set(p.id, people.push(p) - 1);
  }
  const said = messages.filter((m) => index.has(m.from) && index.has(m.to));
  dropped += messages.length - said.length;
  const units = [...people.map(() => 2), ...said.map((m) => (m.label === undefined ? 1 : 2))];
  const kept = fits(units, units.map(() => []));
  const shown = { people: people.slice(0, kept), said: said.slice(0, Math.max(0, kept - people.length)) };
  dropped += people.length - shown.people.length + said.length - shown.said.length;

  const boxes = shown.people.map((p) => {
    const label = short(p.label, STEP_WORDS);
    return { ...p, label, ...sized(PARTICIPANT, label) };
  });
  const words = shown.said.map((m) => (m.label === undefined ? undefined : short(m.label, EDGE_WORDS)));
  const out = layoutSequence(
    boxes.map((b) => ({ width: b.w, height: b.h })),
    shown.said.map((m, k) => {
      const size = words[k] === undefined ? { w: 0, h: FONT_SIZE * LINE_HEIGHT } : wordsOf(words[k]!);
      return { from: index.get(m.from)!, to: index.get(m.to)!, words: { width: size.w, height: size.h } };
    })
  );
  const drawn: NewShape[] = [
    ...boxes.map((b, i): NewShape => ({
      type: "rect",
      data: { x: out.boxes[i]!.x - b.w / 2, y: 0, width: b.w, height: out.height, color: b.color ?? "ink", label: b.label },
    })),
    ...out.boxes.map((c): NewShape => ({
      type: "line",
      data: { points: [{ x: c.x, y: out.height }, { x: c.x, y: out.bottom }], color: "ink", dashed: true },
    })),
    ...shown.said.flatMap((m, k): NewShape[] => {
      const arrow = { type: "arrow", data: { points: out.arrows[k]!, color: "ink", ...(m.reply && { dashed: true }) } };
      return words[k] === undefined ? [arrow] : [arrow, labelText(out.words[k]!.x, out.words[k]!.y, words[k]!)];
    }),
  ];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

// each diagram is laid out whole from one call
const DIAGRAMS: Record<string, (args: any) => { shapes: NewShape[]; dropped: number }> = {
  flowchart: flowchartShapes,
  tree: treeShapes,
  sequence: sequenceShapes,
};

/**
 * Validated tool calls → the shapes they draw. A diagram (a flowchart, a
 * tree or a sequence) is laid out whole, so it is drawn alone: the first one wins and
 * every other call is dropped. Otherwise a shape grows to fit its
 * label, which it carries as its own words (a group's becomes text along its
 * top); whatever comes after a grown shape moves along to keep the gaps the model drew;
 * connect becomes an arrow between two outlines, its label beside it. So the model never has to
 * work out those pixels. `dropped` counts calls that drew nothing: a connect
 * to an unknown id, a repeated id, anything the socket server would refuse,
 * and whole shapes past MAX_DRAWN_SHAPES.
 */
export function toShapes(calls: ToolCall[]): { shapes: NewShape[]; dropped: number } {
  const diagram = calls.find((c) => Object.hasOwn(DIAGRAMS, c.name));
  if (diagram) {
    const { shapes, dropped } = DIAGRAMS[diagram.name]!(diagram.args);
    return { shapes, dropped: dropped + calls.length - 1 };
  }
  // each shape in the order drawn; an arrow waits for the later of its two ends
  const units: NewShape[] = [];
  const boxes: (Box | null)[] = [];
  const named = new Map<string, { at: Box; unit: number }>();
  let dropped = 0;

  const add = (drawn: NewShape, box: Box | null, id?: string) => {
    if ((id !== undefined && named.has(id)) || !isStorable(drawn)) return void dropped++;
    if (id !== undefined && box) named.set(id, { at: box, unit: units.length });
    units.push(drawn);
    boxes.push(box);
  };
  const words = (label: string | undefined) => (label === undefined ? {} : { label });

  for (const { name, args } of calls) {
    const a = rounded(args) as any;
    if (name === "add_rect") {
      const kind = a.kind === "rectangle" ? undefined : a.kind;
      const fit = fitted(kind, a.width, a.height, a.label);
      const width = round(fit.w);
      const height = round(fit.h);
      const x = round(a.x + (a.width - width) / 2);
      const y = round(a.y + (a.height - height) / 2);
      const box: Box = {
        cx: x + width / 2,
        cy: y + height / 2,
        hw: width / 2,
        hh: height / 2,
        outline: kind === "rhombus" ? "diamond" : kind === "parallelogram" ? "slant" : "box",
        drawn: { hw: a.width / 2, hh: a.height / 2 },
      };
      add({ type: "rect", data: { x, y, width, height, color: a.color, ...(kind && { kind }), ...words(a.label) } }, box, a.id);
    } else if (name === "add_circle") {
      const fit = a.label === undefined ? 0 : circleFor(a.label) / 2;
      const radius = round(Math.max(a.radius, fit));
      const box: Box = { cx: a.x, cy: a.y, hw: radius, hh: radius, outline: "circle", drawn: { hw: a.radius, hh: a.radius } };
      add({ type: "circle", data: { centerX: a.x, centerY: a.y, radius, color: a.color, ...words(a.label) } }, box, a.id);
    } else if (name === "add_text") {
      const fontSize = TEXT_SIZES[a.size as keyof typeof TEXT_SIZES] ?? FONT_SIZE;
      const hw = textWidth(a.text, fontSize) / 2;
      const hh = (fontSize * LINE_HEIGHT) / 2;
      const box: Box = { cx: a.x + hw, cy: a.y + hh, hw, hh, outline: "box", drawn: { hw, hh } };
      add({ type: "text", data: { x: a.x, y: a.y, text: a.text, fontSize, fontFamily: FONT, color: a.color } }, box);
    } else if (name === "add_arrow") {
      add({ type: "arrow", data: { points: [a.from, a.to], color: a.color } }, null);
    }
  }

  const placed = boxes.filter((b): b is Box => b !== null);
  units.forEach((shape, i) => {
    const box = boxes[i];
    if (box && shape.type === "rect" && !shape.data.kind && placed.some((b) => holds(box, b))) {
      box.group = { band: shape.data.label === undefined ? 0 : LABEL_ROOM };
    }
  });
  const labelled = calls.flatMap(({ name, args }) => {
    if (name !== "connect") return [];
    const { from, to, label } = args as { from: string; to: string; label?: string };
    const a = named.get(from)?.at;
    const b = named.get(to)?.at;
    return label !== undefined && a && b && a !== b ? [{ from: a, to: b, label }] : [];
  });
  const sx = stretch(placed, "x", labelled);
  const sy = stretch(placed, "y", labelled);
  const laid = units.map((shape, i): NewShape[] => {
    const box = boxes[i];
    if (!box) {
      // a free arrow runs between places, so its ends move with whatever is there
      const points = (shape.data.points as Point[]).map((p) => ({ x: round(p.x + sx(p.x)), y: round(p.y + sy(p.y)) }));
      return [{ type: shape.type, data: { ...shape.data, points } }];
    }
    const edge = (c: number, h: number) => (box.group ? [c - h, c + h] : [c, c]);
    const [left, right] = edge(box.cx, box.hw).map(sx) as [number, number];
    const [top, bottom] = edge(box.cy, box.hh).map(sy) as [number, number];
    const dx = (left + right) / 2;
    const dy = (top + bottom) / 2;
    box.cx += dx;
    box.cy += dy;
    box.hw += (right - left) / 2;
    box.hh += (bottom - top) / 2;
    if (!box.group) return [moved(shape, dx, dy)];
    const { label, ...d } = shape.data as { x: number; y: number; width: number; height: number; label?: string };
    const rect = { type: "rect", data: { ...d, x: round(d.x + left), y: round(d.y + top), width: round(d.width + right - left), height: round(d.height + bottom - top) } };
    if (label === undefined) return [rect];
    // a group's title runs along its top, clear of the shapes inside it, so it stays separate text
    return [rect, labelText(box.cx, rect.data.y + PAD + wordsOf(label).h / 2, label)];
  });

  // after every shape, so a connect may name a shape the model drew later
  const joins: NewShape[][][] = laid.map(() => []);
  for (const { name, args } of calls) {
    if (name !== "connect") continue;
    const a = args as { from: string; to: string; color: string; label?: string };
    const from = named.get(a.from);
    const to = named.get(a.to);
    const arrow = from && to && a.from !== a.to ? connector(from.at, to.at, a.color) : null;
    if (from && to && arrow) joins[Math.max(from.unit, to.unit)]!.push(a.label === undefined ? [arrow] : [arrow, arrowLabel(arrow, a.label)]);
    else dropped++;
  }

  // whole shapes in the order drawn, each with the arrows it completes (and their words), while they fit; arrows on top
  const kept = fits(laid.map((unit) => unit.length), joins.map((js) => js.map((join) => join.length)));
  for (let i = kept; i < laid.length; i++) dropped += 1 + joins[i]!.length;
  return { shapes: [...laid.slice(0, kept).flat(), ...joins.slice(0, kept).flat(2)], dropped };
}
