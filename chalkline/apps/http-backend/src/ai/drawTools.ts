import { z } from "zod";
import { SHAPE_DATA } from "@repo/common/protocol";
import type { Tool, ToolCall } from "./types";

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const Coord = z.number().min(-100_000).max(100_000);
const Color = z.enum(["ink", "red", "blue", "green", "amber", "purple"]);
const Point = z.object({ x: Coord, y: Coord });

export const DRAW_TOOLS: Tool[] = [
  {
    name: "add_rect",
    description: "Draw a rectangle. x,y is its top-left corner.",
    schema: z.object({ x: Coord, y: Coord, width: z.number().min(10).max(5000), height: z.number().min(10).max(5000), color: Color }),
  },
  {
    name: "add_text",
    description: "Write a short piece of text. x,y is its top-left corner.",
    schema: z.object({ x: Coord, y: Coord, text: z.string().min(1).max(200), color: Color }),
  },
  {
    name: "add_arrow",
    description: "Draw a straight arrow from one point to another.",
    schema: z.object({ from: Point, to: Point, color: Color }),
  },
];

type NewShape = { type: string; data: Record<string, unknown> };

/** A validated tool call → the shape it draws, checked again against what the socket server accepts. */
export function toShape(call: ToolCall): NewShape | null {
  const a = call.args as any;
  const shape: NewShape | null =
    call.name === "add_rect"
      ? { type: "rect", data: { x: a.x, y: a.y, width: a.width, height: a.height, color: a.color } }
      : call.name === "add_text"
        ? { type: "text", data: { x: a.x, y: a.y, text: a.text, fontSize: 20, fontFamily: FONT, color: a.color } }
        : call.name === "add_arrow"
          ? { type: "arrow", data: { points: [a.from, a.to], color: a.color } }
          : null;
  if (!shape) return null;
  const schema = SHAPE_DATA[shape.type as keyof typeof SHAPE_DATA];
  return schema?.safeParse(shape.data).success ? shape : null;
}
