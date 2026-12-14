import { z } from "zod";
import type { Provider } from "./providers";
import type { Tool, ToolCall } from "./types";

/** Parts labelled at most: when the request names parts, and when it names none. And words a label keeps. */
export const MAX_PARTS = 8;
export const MAX_UNNAMED_PARTS = 6;
export const PART_WORDS = 5;
/** A part narrower or shorter than this share of the image is too small to point at. */
const MIN_PART = 0.01;

// loose on purpose: a call that fails the schema is dropped whole, so limits are kept in code
export const ANNOTATE_TOOLS: Tool[] = [
  {
    name: "annotate",
    description: "Label parts of the image: each a short label and a box around that part, as the prompt says to give boxes.",
    schema: z.object({
      parts: z.array(z.object({ label: z.string().max(200), box: z.array(z.number()).length(4) })).max(40),
    }),
  },
];

/** The instruction, with how this provider's models give boxes: Gemini in the 0-1000 form it learned, the rest in pixels. */
export function annotatePrompt(provider: Provider, size: { width: number; height: number }, instruction: string): string {
  const boxes =
    provider === "gemini"
      ? "Give each box as [ymin, xmin, ymax, xmax], each from 0 to 1000 across the image."
      : `The image is ${size.width}×${size.height} pixels. Give each box as [x1, y1, x2, y2] in pixels from its top-left corner.`;
  return `${boxes}\n\n${instruction ? `Label: ${instruction}` : "Label the main parts of this image."}`;
}

export type LabelledPart = { label: string; box: [number, number, number, number] };

/**
 * The parts a model labelled, each box as fractions of the image
 * [left, top, right, bottom]: in order, inside the image, big enough to
 * point at, at most `max`, each label cut to PART_WORDS words.
 */
export function toParts(calls: ToolCall[], provider: Provider, size: { width: number; height: number }, max = MAX_PARTS): LabelledPart[] {
  const parts: LabelledPart[] = [];
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  for (const call of calls) {
    for (const p of (call.args as { parts: { label: string; box: number[] }[] }).parts) {
      if (parts.length === max) return parts;
      const label = p.label.trim().split(/\s+/).slice(0, PART_WORDS).join(" ");
      const [a, b, c, d] = p.box as [number, number, number, number];
      const [x1, y1, x2, y2] = provider === "gemini" ? [b / 1000, a / 1000, d / 1000, c / 1000] : [a / size.width, b / size.height, c / size.width, d / size.height];
      const box: LabelledPart["box"] = [clamp(Math.min(x1, x2)), clamp(Math.min(y1, y2)), clamp(Math.max(x1, x2)), clamp(Math.max(y1, y2))];
      if (!label || box[2] - box[0] < MIN_PART || box[3] - box[1] < MIN_PART) continue;
      parts.push({ label, box });
    }
  }
  return parts;
}
