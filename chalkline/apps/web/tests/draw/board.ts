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
export const image = (id: string, x: number, y: number, width: number, height: number): Shape =>
  ({ type: "image", id, x, y, width, height, hash: "ab".repeat(32), color: "ink" }) as Shape;
export const text = (id: string, x: number, y: number, words: string): Shape =>
  ({ type: "text", id, x, y, text: words, fontSize: 20, fontFamily: "sans-serif", color: "ink" }) as Shape;

/**
 * A sequence diagram as the AI draws one: lifelines hang from the boxes, each
 * message runs between two of them with its words 6px above, and b talks to
 * itself in a loop with its words beside it.
 */
export const sequence = (names: string[] = []): Shape[] => [
  ...["a", "b", "c"].map((id, i) => rect(id, i * 200, 0, 100, 40, names[i] ? { label: names[i] } : {})),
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

/** The AI's login flowchart as the board stored it: arrows stop 6px short of each outline, the loop back leaves the decision's slanted side. */
export const flow = (): Shape[] => [
  circle("start", 1160, -1, 44, "Start"),
  rect("password", 1028, 123, 264, 70, { kind: "parallelogram", label: "Enter password" }),
  rect("valid", 1070, 298, 180, 100, { kind: "rhombus", label: "Valid?" }),
  rect("in", 1080, 503, 160, 70, { label: "Signed in" }),
  circle("end", 1160, 693, 40, "End"),
  arrow("a1", [1160, 49], [1160, 117]),
  arrow("a2", [1160, 199], [1160, 292]),
  arrow("a3", [1160, 404], [1160, 497]),
  text("yes", 1171, 439, "Yes"),
  arrow("a4", [1108, 321], [1108, 199]),
  text("no", 1118, 234, "No"),
  arrow("a5", [1160, 579], [1160, 647]),
];

/** The AI's org chart as stored: lines meet the outlines, and a parent's lines share their first stretch. */
export const org = (): Shape[] => [
  rect("ceo", 1770, 189, 120, 70, { label: "Ada Park\nCEO" }),
  rect("cto", 1577, 329, 120, 50, { label: "CTO" }),
  rect("coo", 1807, 329, 120, 50, { label: "COO" }),
  rect("web", 1502, 449, 120, 50, { label: "Web team" }),
  line("l1", [1830, 259], [1830, 294], [1637, 294], [1637, 329]),
  line("l2", [1830, 259], [1830, 294], [1867, 294], [1867, 329]),
  line("l3", [1637, 379], [1637, 414], [1562, 414], [1562, 449]),
];

/** A hand-drawn mind map, one branch a side: each branch has more lines than the topic. */
export const mind = (topic: "circle" | "box" = "circle"): Shape[] => [
  topic === "circle" ? circle("food", 0, 0, 60, "Food") : rect("food", -60, -30, 120, 60, { label: "Food" }),
  rect("fruit", 200, -25, 120, 50, { label: "Fruit" }),
  rect("veg", -320, -25, 120, 50, { label: "Veg" }),
  ...["Apple", "Pear", "Plum"].map((label, i) => rect(label, 420, -115 + i * 95, 100, 40, { label })),
  ...["Kale", "Leek", "Okra"].map((label, i) => rect(label, -520, -115 + i * 95, 100, 40, { label })),
  line("tf", [60, 0], [200, 0]),
  line("tv", [-60, 0], [-200, 0]),
  ...[0, 1, 2].map((i) => line(`f${i}`, [320, 0], [420, -95 + i * 95])),
  ...[0, 1, 2].map((i) => line(`v${i}`, [-320, 0], [-420, -95 + i * 95])),
];

/** Two steps in a group titled Checkout, and a third outside it. */
export const group = (): Shape[] => [
  rect("group", 0, 0, 400, 300),
  text("title", 20, 10, "Checkout"),
  rect("cart", 40, 80, 120, 60, { label: "Cart" }),
  rect("pay", 240, 80, 120, 60, { label: "Pay" }),
  rect("done", 500, 80, 120, 60, { label: "Done" }),
  arrow("in", [166, 110], [234, 110]),
  arrow("out", [366, 110], [494, 110]),
];

/** One of everything the AI can read: a flowchart, a group, a sequence diagram, a stray arrow, a note, a scribble and an image. */
export const mixed = (): Shape[] => [
  ...flow(),
  ...group(),
  ...sequence(["Shopper", "API", "Bank"]).map((s) => {
    const down = "points" in s ? { points: s.points.map((p) => ({ x: p.x, y: p.y + 900 })) } : { y: (s as { y: number }).y + 900 };
    return { ...s, id: `s${s.id}`, ...down } as Shape;
  }),
  arrow("stray", [626, 110], [800, 110]),
  text("note", 0, 1400, "Remember tax"),
  { type: "pencil", id: "scribble", color: "ink", points: [{ x: 0, y: 1500 }, { x: 40, y: 1540 }] } as Shape,
  image("photo", 200, 1500, 80, 60),
];
