import { z } from "zod";
import { SHAPE_DATA } from "@repo/common/protocol";
import type { Tool, ToolCall } from "./types";

// the web app's DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE and LINE_HEIGHT, so AI text looks like anyone's
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;
const TEXT_SIZES = { small: 16, medium: 20, large: 32 } as const;
// the server cannot measure text, so a label's width is estimated from its length
const CHAR_WIDTH = 0.55;
const ARROW_GAP = 6;

/** Most shapes one drawing may hold; the rest are dropped and counted. */
export const MAX_DRAWN_SHAPES = 100;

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
 * to an unknown id, a repeated id, anything the socket server would refuse.
 */
export function toShapes(calls: ToolCall[]): { shapes: NewShape[]; dropped: number } {
  const shapes: NewShape[] = [];
  const named = new Map<string, Placed>();
  let dropped = 0;

  const place = (id: string | undefined, drawn: NewShape, at: Placed, label: string | undefined) => {
    if ((id !== undefined && named.has(id)) || !isStorable(drawn)) return dropped++;
    shapes.push(drawn);
    if (id !== undefined) named.set(id, at);
    if (label !== undefined) shapes.push(labelText(at, label));
  };

  for (const { name, args } of calls) {
    const a = args as any;
    if (name === "add_rect") {
      const kind = a.kind === "rectangle" ? undefined : a.kind;
      const drawn = { type: "rect", data: { x: a.x, y: a.y, width: a.width, height: a.height, color: a.color, ...(kind && { kind }) } };
      const at: Placed = { cx: a.x + a.width / 2, cy: a.y + a.height / 2, hw: a.width / 2, hh: a.height / 2, outline: kind === "rhombus" ? "diamond" : "box" };
      place(a.id, drawn, at, a.label);
    } else if (name === "add_circle") {
      const drawn = { type: "circle", data: { centerX: a.x, centerY: a.y, radius: a.radius, color: a.color } };
      place(a.id, drawn, { cx: a.x, cy: a.y, hw: a.radius, hh: a.radius, outline: "circle" }, a.label);
    } else if (name === "add_text") {
      const fontSize = TEXT_SIZES[a.size as keyof typeof TEXT_SIZES] ?? FONT_SIZE;
      const drawn = { type: "text", data: { x: a.x, y: a.y, text: a.text, fontSize, fontFamily: FONT, color: a.color } };
      if (isStorable(drawn)) shapes.push(drawn);
      else dropped++;
    } else if (name === "add_arrow") {
      const drawn = { type: "arrow", data: { points: [a.from, a.to], color: a.color } };
      if (isStorable(drawn)) shapes.push(drawn);
      else dropped++;
    }
  }

  // after every shape, so a connect may name a shape the model drew later
  for (const { name, args } of calls) {
    if (name !== "connect") continue;
    const a = args as { from: string; to: string; color: string };
    const from = named.get(a.from);
    const to = named.get(a.to);
    const arrow = from && to && a.from !== a.to ? connector(from, to, a.color) : null;
    if (arrow) shapes.push(arrow);
    else dropped++;
  }

  if (shapes.length > MAX_DRAWN_SHAPES) {
    dropped += shapes.length - MAX_DRAWN_SHAPES;
    shapes.length = MAX_DRAWN_SHAPES;
  }
  return { shapes, dropped };
}
