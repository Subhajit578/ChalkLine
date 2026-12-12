import type { Shape } from "./Game";
import { CYLINDER_CAP, PARALLELOGRAM_SLANT } from "./routing.ts";

/**
 * Where the words inside a box or circle go. Pure: text is measured through
 * the function passed in, so the canvas measures it in the app and tests use
 * a fake.
 *
 * The space each outline leaves for words is the inverse of how
 * http-backend's drawTools.ts (`fitted`) grows an AI shape to fit its label,
 * so AI words land on as many lines as the server sized the shape for.
 */

/** Room between a shape's words and its outline (drawTools.ts sizes AI shapes with the same; its test checks). */
export const LABEL_PAD = 10;

export type Labelled = Extract<Shape, { type: "rect" | "circle" }>;
export type Measure = (text: string) => number;

/** The narrowest words are wrapped at, so a shape too small for them gets a few characters a line, not one. */
export const minLabelWidth = (lineHeight: number) => 2 * lineHeight;

/** Lines that fit `width`: broken at spaces, a word too long for a line broken where it overflows, line breaks kept. */
export function wrapLines(text: string, width: number, measure: Measure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      if (!word) continue;
      const tried = line ? `${line} ${word}` : word;
      if (measure(tried) <= width) {
        line = tried;
        continue;
      }
      if (line) lines.push(line);
      // by characters, not UTF-16 units, so an emoji is never cut in half
      let chars = Array.from(word);
      while (chars.length > 1 && measure(chars.join("")) > width) {
        // the longest start of the word that fits, at least one character so this always ends
        let lo = 1;
        let hi = chars.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (measure(chars.slice(0, mid).join("")) <= width) lo = mid;
          else hi = mid - 1;
        }
        lines.push(chars.slice(0, lo).join(""));
        chars = chars.slice(lo);
      }
      line = chars.join("");
    }
    lines.push(line);
  }
  return lines;
}

/** The middle of a shape's words, and how wide each line may be, when they take `count` lines of `lineHeight`. */
export function labelArea(shape: Labelled, count: number, lineHeight: number): { cx: number; cy: number; width: number } {
  const band = count * lineHeight + 2 * LABEL_PAD;
  if (shape.type === "circle") {
    const r = Math.abs(shape.radius);
    // the narrower of the two chords at the top and bottom of the band
    return { cx: shape.centerX, cy: shape.centerY, width: 2 * Math.sqrt(Math.max(0, r * r - (band / 2) ** 2)) - 2 * LABEL_PAD };
  }
  // dragging up or left stores negative sizes; the renderer draws the same box either way
  const w = Math.abs(shape.width);
  const h = Math.abs(shape.height);
  const cx = Math.min(shape.x, shape.x + shape.width) + w / 2;
  const cy = Math.min(shape.y, shape.y + shape.height) + h / 2;
  const inside = (width: number) => width - 2 * LABEL_PAD;
  switch (shape.kind) {
    // a diamond narrows away from its middle
    case "rhombus":
      return { cx, cy, width: inside(w * (1 - band / h)) };
    // the words sit at the centroid, a sixth below the middle, where the triangle is two thirds as wide as its base
    case "triangle":
      return { cx, cy: cy + h / 6, width: inside(w * (2 / 3 - band / (2 * h))) };
    // the slanted sides come in furthest at the words' top and bottom corners
    case "parallelogram":
      return { cx, cy, width: inside(w * (1 - PARALLELOGRAM_SLANT - (PARALLELOGRAM_SLANT * count * lineHeight) / h)) };
    // on the front, below the top cap's rim
    case "cylinder":
      return { cx, cy: cy + Math.min(h / 2, w * CYLINDER_CAP), width: inside(w) };
    default:
      return { cx, cy, width: inside(w) };
  }
}

/**
 * A shape's words laid out: its lines, their centre line and the top of the
 * first. Outlines that narrow lose width with every line, so it tries again
 * with the count it got until they agree. Words that cannot fit spill out
 * above and below, centred.
 */
export function labelLayout(shape: Labelled, measure: Measure, lineHeight: number): { lines: string[]; cx: number; top: number } {
  const text = shape.label ?? "";
  const floor = minLabelWidth(lineHeight);
  let count = 1;
  for (;;) {
    const area = labelArea(shape, count, lineHeight);
    const lines = wrapLines(text, Math.max(area.width, floor), measure);
    if (lines.length <= count || area.width <= floor || count >= 100) {
      return { lines, cx: area.cx, top: area.cy - (lines.length * lineHeight) / 2 };
    }
    count = lines.length;
  }
}
