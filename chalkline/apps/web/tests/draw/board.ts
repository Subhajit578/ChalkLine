import type { Shape } from "../../draw/Game";
import type { Bounds } from "../../draw/hitTest";

/** Shapes for the board tests, and boundsOf with text measured as the AI sizes it. Not a test file itself. */

// renderer.ts's LINE_HEIGHT, and the AI's width per character; renderer.ts can't load under node
const LINE_HEIGHT = 1.25;
const CHAR_WIDTH = 0.55;

export function boxOf(s: Shape): Bounds {
  if (s.type === "rect" || s.type === "image") {
    return { left: Math.min(s.x, s.x + s.width), right: Math.max(s.x, s.x + s.width), top: Math.min(s.y, s.y + s.height), bottom: Math.max(s.y, s.y + s.height) };
  }
  if (s.type === "circle") {
    const r = Math.abs(s.radius);
    return { left: s.centerX - r, right: s.centerX + r, top: s.centerY - r, bottom: s.centerY + r };
  }
  if (s.type === "text") {
    const lines = s.text.split("\n");
    const width = Math.max(...lines.map((l) => l.length)) * s.fontSize * CHAR_WIDTH;
    return { left: s.x, top: s.y, right: s.x + width, bottom: s.y + lines.length * s.fontSize * LINE_HEIGHT };
  }
  const xs = s.points.map((p) => p.x);
  const ys = s.points.map((p) => p.y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export const rect = (id: string, x: number, y: number, width: number, height: number, extra: object = {}): Shape =>
  ({ type: "rect", id, x, y, width, height, color: "ink", ...extra }) as Shape;
export const circle = (id: string, centerX: number, centerY: number, radius: number, label?: string): Shape =>
  ({ type: "circle", id, centerX, centerY, radius, color: "ink", ...(label && { label }) }) as Shape;
const run = (type: "line" | "arrow") => (id: string, ...points: [number, number][]): Shape =>
  ({ type, id, color: "ink", points: points.map(([x, y]) => ({ x, y })) }) as Shape;
export const arrow = run("arrow");
export const line = run("line");
export const text = (id: string, x: number, y: number, words: string): Shape =>
  ({ type: "text", id, x, y, text: words, fontSize: 20, fontFamily: "sans-serif", color: "ink" }) as Shape;

/**
 * A sequence diagram as the AI draws one: lifelines hang from the boxes, each
 * message runs between two of them with its words 6px above, and b talks to
 * itself in a loop with its words beside it.
 */
export const sequence = (): Shape[] => [
  rect("a", 0, 0, 100, 40),
  rect("b", 200, 0, 100, 40),
  rect("c", 400, 0, 100, 40),
  line("la", [50, 40], [50, 280]),
  line("lb", [250, 40], [250, 280]),
  line("lc", [450, 40], [450, 280]),
  arrow("m1", [50, 90], [250, 90]),
  text("w1", 122.5, 59, "Order"),
  arrow("m2", [250, 140], [450, 140]),
  text("w2", 317, 109, "Charge"),
  arrow("m3", [450, 190], [250, 190]),
  text("w3", 339, 159, "OK"),
  arrow("loop", [250, 220], [280, 220], [280, 246], [250, 246]),
  text("w4", 286, 220.5, "Save"),
];
