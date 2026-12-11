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
    schema: z.object({ from: Name, to: Name, color: Color }),
  },
  {
    name: "add_arrow",
    description: "Draw a straight arrow from one point to another.",
    schema: z.object({ from: Point, to: Point, color: Color }),
  },
];

export type NewShape = { type: string; data: Record<string, unknown> };
type Outline = "box" | "diamond" | "circle";
type Placed = { cx: number; cy: number; hw: number; hh: number; outline: Outline };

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

function labelText(at: Placed, text: string): NewShape {
  const width = text.length * FONT_SIZE * CHAR_WIDTH;
  const height = FONT_SIZE * LINE_HEIGHT;
  return {
    type: "text",
    data: { x: round(at.cx - width / 2), y: round(at.cy - height / 2), text, fontSize: FONT_SIZE, fontFamily: FONT, color: "ink" },
  };
}

/** How far along the line from a shape's centre (0) toward (dx, dy) (1) its outline is crossed. */
function exitAt(at: Placed, dx: number, dy: number): number {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (at.outline === "circle") return at.hw / Math.hypot(dx, dy);
  if (at.outline === "diamond") return 1 / (ax / at.hw + ay / at.hh);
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

const isStorable = (shape: NewShape) => SHAPE_DATA[shape.type as keyof typeof SHAPE_DATA]?.safeParse(shape.data).success === true;

/**
 * Validated tool calls → the shapes they draw. Labels become centred text and
 * connect becomes an arrow between two outlines, so the model never has to
 * work out those pixels. `dropped` counts calls that drew nothing: a connect
 * to an unknown id, a repeated id, anything the socket server would refuse,
 * and whole shapes past MAX_DRAWN_SHAPES.
 */
export function toShapes(calls: ToolCall[]): { shapes: NewShape[]; dropped: number } {
  // each shape with its label, in the order drawn; an arrow waits for the later of its two ends
  const units: NewShape[][] = [];
  const named = new Map<string, { at: Placed; unit: number }>();
  let dropped = 0;

  const add = (drawn: NewShape, own?: { id: string | undefined; at: Placed; label: string | undefined }) => {
    if ((own?.id !== undefined && named.has(own.id)) || !isStorable(drawn)) return void dropped++;
    if (own?.id !== undefined) named.set(own.id, { at: own.at, unit: units.length });
    units.push(own?.label !== undefined ? [drawn, labelText(own.at, own.label)] : [drawn]);
  };

  for (const { name, args } of calls) {
    const a = rounded(args) as any;
    if (name === "add_rect") {
      const kind = a.kind === "rectangle" ? undefined : a.kind;
      const drawn = { type: "rect", data: { x: a.x, y: a.y, width: a.width, height: a.height, color: a.color, ...(kind && { kind }) } };
      const at: Placed = { cx: a.x + a.width / 2, cy: a.y + a.height / 2, hw: a.width / 2, hh: a.height / 2, outline: kind === "rhombus" ? "diamond" : "box" };
      add(drawn, { id: a.id, at, label: a.label });
    } else if (name === "add_circle") {
      const drawn = { type: "circle", data: { centerX: a.x, centerY: a.y, radius: a.radius, color: a.color } };
      add(drawn, { id: a.id, at: { cx: a.x, cy: a.y, hw: a.radius, hh: a.radius, outline: "circle" }, label: a.label });
    } else if (name === "add_text") {
      const fontSize = TEXT_SIZES[a.size as keyof typeof TEXT_SIZES] ?? FONT_SIZE;
      add({ type: "text", data: { x: a.x, y: a.y, text: a.text, fontSize, fontFamily: FONT, color: a.color } });
    } else if (name === "add_arrow") {
      add({ type: "arrow", data: { points: [a.from, a.to], color: a.color } });
    }
  }

  // after every shape, so a connect may name a shape the model drew later
  const joins: NewShape[][] = units.map(() => []);
  for (const { name, args } of calls) {
    if (name !== "connect") continue;
    const a = args as { from: string; to: string; color: string };
    const from = named.get(a.from);
    const to = named.get(a.to);
    const arrow = from && to && a.from !== a.to ? connector(from.at, to.at, a.color) : null;
    if (from && to && arrow) joins[Math.max(from.unit, to.unit)]!.push(arrow);
    else dropped++;
  }

  // whole shapes in the order drawn, each with the arrows it completes, while they fit; arrows on top
  const shapes: NewShape[] = [];
  const arrows: NewShape[] = [];
  let kept = 0;
  for (; kept < units.length; kept++) {
    if (shapes.length + arrows.length + units[kept]!.length + joins[kept]!.length > MAX_DRAWN_SHAPES) break;
    shapes.push(...units[kept]!);
    arrows.push(...joins[kept]!);
  }
  for (let i = kept; i < units.length; i++) dropped += 1 + joins[i]!.length;
  return { shapes: [...shapes, ...arrows], dropped };
}
