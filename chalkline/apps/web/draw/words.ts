import type { Shape } from "./Game";
import { LABEL_PAD, labelArea, labelLayout, type Labelled, type Measure } from "./labels.ts";
import { CYLINDER_CAP } from "./routing.ts";

/** Shapes Fix spelling or Translate sends at once: the server's MAX_WORD_ITEMS. */
export const WORDS_ITEMS = 300;
/** Characters it sends at once, which keeps the request well under the API's 100kb body limit. */
export const WORDS_CHARS = 24_000;

/** The words a shape carries: a text shape's text, a box's or circle's label (maybe none); null for shapes that carry none. */
export function wordsOf(shape: Shape): string | null {
  if (shape.type === "text") return shape.text;
  if (shape.type === "rect" || shape.type === "circle") return shape.label ?? "";
  return null;
}

/**
 * One step bigger around its middle towards fitting its words, or null when
 * they fit: every line and every word inside the outline, the lines no taller
 * than the shape. A circle, diamond or triangle narrows away from its middle,
 * so it grows both ways, keeping its shape, as drawTools.ts's `fitted` grows
 * them; a box grows wider only for a word wider than it, else taller.
 */
function bigger(shape: Labelled, measure: Measure, lineHeight: number): Labelled | null {
  const { lines } = labelLayout(shape, measure, lineHeight);
  const room = labelArea(shape, lines.length, lineHeight).width;
  const words = (shape.label ?? "").split(/\s+/).filter(Boolean);
  const over = Math.max(0, ...[...lines, ...words].map((text) => measure(text) - room));
  if (shape.type === "circle") return over > 0 ? { ...shape, radius: Math.abs(shape.radius) + lineHeight / 2 } : null;
  const w = Math.abs(shape.width);
  const h = Math.abs(shape.height);
  if (w === 0 || h === 0) return null;
  const sized = (width: number, height: number): Labelled => ({
    ...shape,
    x: Math.min(shape.x, shape.x + shape.width) + (w - width) / 2,
    y: Math.min(shape.y, shape.y + shape.height) + (h - height) / 2,
    width,
    height,
  });
  // in these the room goes negative when the lines are too tall, so `over` covers height too
  if (shape.kind === "rhombus" || shape.kind === "triangle") return over > 0 ? sized((w * (h + lineHeight)) / h, h + lineHeight) : null;
  if (over > 0) return sized(w + Math.ceil(over), h);
  const needed = lines.length * lineHeight + 2 * LABEL_PAD + (shape.kind === "cylinder" ? 2 * CYLINDER_CAP * w : 0);
  return needed > h ? sized(w, h + Math.ceil(needed - h)) : null;
}

/**
 * A shape with new words: a text shape's text, a box's or circle's label.
 * Words that no longer fit grow the shape around its middle until they do;
 * words that fit, or didn't fit before either (the drawer's choice), leave
 * the size alone. Pure.
 */
export function withWords(shape: Shape, text: string, measure: Measure, lineHeight: number): Shape {
  if (shape.type === "text") return { ...shape, text };
  if (shape.type !== "rect" && shape.type !== "circle") return shape;
  let next: Labelled = { ...shape, label: text };
  if (bigger(shape, measure, lineHeight)) return next;
  for (let i = 0, step = bigger(next, measure, lineHeight); step && i < 100; i++, step = bigger(next, measure, lineHeight)) next = step;
  return next;
}
