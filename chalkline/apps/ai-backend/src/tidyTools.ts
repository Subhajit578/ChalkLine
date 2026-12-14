import { z } from "zod";
import type { Tool } from "./types";

/** The model only names an operation; the browser does the geometry (apps/web/draw/tidy.ts). */
export const TIDY_TOOLS: Tool[] = [
  {
    name: "align",
    description: "Line the selected shapes up on one edge or centre line of the selection.",
    schema: z.object({ edge: z.enum(["left", "center", "right", "top", "middle", "bottom"]) }),
  },
  {
    name: "distribute",
    description: "Space the selected shapes evenly along an axis, never overlapping. The two outermost stay where they are, unless the shapes need more room.",
    schema: z.object({ axis: z.enum(["horizontal", "vertical"]) }),
  },
  {
    name: "match_size",
    description: "Make the selected boxes, circles and images the same size. Text and lines keep their size.",
    schema: z.object({ dimension: z.enum(["width", "height", "both"]), to: z.enum(["largest", "smallest"]) }),
  },
];
