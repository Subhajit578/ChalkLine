import { z } from "zod";
import { MAX_GENERATION_SHAPES } from "@repo/backend-common/generation";
import { SHAPE_DATA } from "@repo/common/protocol";
import type { Tool, ToolCall } from "./types";

// the web app's DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE and LINE_HEIGHT, so AI text looks like anyone's;
// copied because the web app depends on no @repo package, and drawTools.test.ts fails if they drift
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_SIZE = 20;
export const LINE_HEIGHT = 1.25;
const TEXT_SIZES = { small: 16, medium: 20, large: 32 } as const;
// the server cannot measure text, so a label's width is estimated from its length
const CHAR_WIDTH = 0.55;
const ARROW_GAP = 6;
// room between a label and its outline
const PAD = 10;
// the height a label needs inside its outline, and along a group's top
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

function labelText(cx: number, cy: number, text: string): NewShape {
  const width = textWidth(text);
  const height = FONT_SIZE * LINE_HEIGHT;
  return {
    type: "text",
    data: { x: round(cx - width / 2), y: round(cy - height / 2), text, fontSize: FONT_SIZE, fontFamily: FONT, color: "ink" },
  };
}

/** The box a shape needs for its label to sit inside its outline; never smaller than the model drew it. */
function fitted(kind: string | undefined, w: number, h: number, label: string | undefined): { w: number; h: number } {
  if (label === undefined) return { w, h };
  const line = FONT_SIZE * LINE_HEIGHT;
  const tw = textWidth(label) + 2 * PAD;
  const th = LABEL_ROOM;
  // a rhombus narrows away from its middle, so it grows both ways, keeping its shape
  const grown = (k: number) => (k > 1 ? { w: w * k, h: h * k } : { w, h });
  if (kind === "rhombus") return grown(tw / w + th / h);
  // a triangle's label sits at its centroid, where it is two thirds as wide as its base
  if (kind === "triangle") return grown(Math.max((1.5 * tw) / w + (0.75 * th) / h, (1.5 * th) / h));
  const height = Math.max(h, th);
  // the slanted sides come in furthest at the label's top and bottom corners
  if (kind === "parallelogram") return { w: Math.max(w, tw / (1 - PARALLELOGRAM_SLANT * (1 + line / height))), h: height };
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
    const room = along ? textWidth(label) + 2 * PAD : LABEL_ROOM;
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

/** How far along the line from a shape's centre (0) toward (dx, dy) (1) its outline is crossed. */
function exitAt(at: Placed, dx: number, dy: number): number {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (at.outline === "circle") return at.hw / Math.hypot(dx, dy);
  if (at.outline === "diamond") return 1 / (ax / at.hw + ay / at.hh);
  // a parallelogram's sides lean right going up
  if (at.outline === "slant") {
    const side = ((1 - PARALLELOGRAM_SLANT) * at.hw) / Math.abs(dx + (PARALLELOGRAM_SLANT * at.hw * dy) / at.hh);
    return Math.min(side, ay ? at.hh / ay : Infinity);
  }
  return Math.min(ax ? at.hw / ax : Infinity, ay ? at.hh / ay : Infinity);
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
  const away = (Math.abs(nx) * textWidth(text) + Math.abs(ny) * FONT_SIZE * LINE_HEIGHT) / 2 + PAD;
  return labelText((p.x + q.x) / 2 + nx * away, (p.y + q.y) / 2 + ny * away, text);
}

/**
 * Draw's stop rule: every shape given an id has an arrow, so nothing is left
 * to connect. A model that drew its boxes and is waiting to connect them gets
 * another round; one that did it all at once costs only the one.
 */
export function allConnected(calls: ToolCall[]): boolean {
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

/**
 * Validated tool calls → the shapes they draw. A shape grows to fit its
 * label, which becomes centred text (along the top of a group); whatever
 * comes after a grown shape moves along to keep the gaps the model drew;
 * connect becomes an arrow between two outlines, its label beside it. So the model never has to
 * work out those pixels. `dropped` counts calls that drew nothing: a connect
 * to an unknown id, a repeated id, anything the socket server would refuse,
 * and whole shapes past MAX_DRAWN_SHAPES.
 */
export function toShapes(calls: ToolCall[]): { shapes: NewShape[]; dropped: number } {
  // each shape with its label, in the order drawn; an arrow waits for the later of its two ends
  const units: NewShape[][] = [];
  const boxes: (Box | null)[] = [];
  const named = new Map<string, { at: Box; unit: number }>();
  let dropped = 0;

  const add = (drawn: NewShape, box: Box | null, id?: string, label?: NewShape) => {
    if ((id !== undefined && named.has(id)) || !isStorable(drawn)) return void dropped++;
    if (id !== undefined && box) named.set(id, { at: box, unit: units.length });
    units.push(label ? [drawn, label] : [drawn]);
    boxes.push(box);
  };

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
      const labelY = box.cy + (kind === "cylinder" ? Math.min(box.hh, CYLINDER_CAP * width) : kind === "triangle" ? height / 6 : 0);
      const label = a.label === undefined ? undefined : labelText(box.cx, labelY, a.label);
      add({ type: "rect", data: { x, y, width, height, color: a.color, ...(kind && { kind }) } }, box, a.id, label);
    } else if (name === "add_circle") {
      const fit = a.label === undefined ? 0 : Math.hypot(textWidth(a.label) + 2 * PAD, LABEL_ROOM) / 2;
      const radius = round(Math.max(a.radius, fit));
      const box: Box = { cx: a.x, cy: a.y, hw: radius, hh: radius, outline: "circle", drawn: { hw: a.radius, hh: a.radius } };
      const label = a.label === undefined ? undefined : labelText(a.x, a.y, a.label);
      add({ type: "circle", data: { centerX: a.x, centerY: a.y, radius, color: a.color } }, box, a.id, label);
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
  units.forEach(([shape, label], i) => {
    const box = boxes[i];
    if (box && shape!.type === "rect" && !shape!.data.kind && placed.some((b) => holds(box, b))) {
      box.group = { band: label ? LABEL_ROOM : 0 };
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
  const laid = units.map((unit, i): NewShape[] => {
    const box = boxes[i];
    if (!box) {
      // a free arrow runs between places, so its ends move with whatever is there
      return unit.map(({ type, data }) => ({
        type,
        data: { ...data, points: (data.points as Point[]).map((p) => ({ x: round(p.x + sx(p.x)), y: round(p.y + sy(p.y)) })) },
      }));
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
    const [shape, label] = unit as [NewShape, NewShape?];
    if (!box.group) return unit.map((s) => moved(s, dx, dy));
    const d = shape.data as { x: number; y: number; width: number; height: number };
    const rect = { type: "rect", data: { ...d, x: round(d.x + left), y: round(d.y + top), width: round(d.width + right - left), height: round(d.height + bottom - top) } };
    if (!label) return [rect];
    const on = moved(label, dx, 0);
    return [rect, { ...on, data: { ...on.data, y: rect.data.y + PAD } }];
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
  const shapes: NewShape[] = [];
  const arrows: NewShape[] = [];
  let kept = 0;
  for (; kept < laid.length; kept++) {
    const ends = joins[kept]!.flat();
    if (shapes.length + arrows.length + laid[kept]!.length + ends.length > MAX_DRAWN_SHAPES) break;
    shapes.push(...laid[kept]!);
    arrows.push(...ends);
  }
  for (let i = kept; i < laid.length; i++) dropped += 1 + joins[i]!.length;
  return { shapes: [...shapes, ...arrows], dropped };
}
