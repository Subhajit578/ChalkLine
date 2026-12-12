import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mintGeneration } from "@repo/backend-common/generation";
import { ClientMessageSchema } from "@repo/common/protocol";
import {
  allConnected,
  CYLINDER_CAP,
  FONT,
  FONT_SIZE,
  LINE_HEIGHT,
  MAX_DRAWN_SHAPES,
  PARALLELOGRAM_SLANT,
  toShapes,
  type NewShape,
} from "../../src/ai/drawTools";
import type { ToolCall } from "../../src/ai/types";

const rect = (id: string, x: number, y: number, extra: object = {}): ToolCall => ({
  name: "add_rect",
  args: { id, x, y, width: 100, height: 100, color: "ink", ...extra },
});
const connect = (from: string, to: string, label?: string): ToolCall => ({ name: "connect", args: { from, to, color: "ink", ...(label && { label }) } });
const arrowOf = (shapes: NewShape[]) => shapes.find((s) => s.type === "arrow")?.data.points as { x: number; y: number }[];
type Rect = { x: number; y: number; width: number; height: number; kind?: string };
const rectsOf = (shapes: NewShape[]) => shapes.filter((s) => s.type === "rect").map((s) => s.data as Rect);

/** A label's box, as the server estimates it. */
function extentOf(shapes: NewShape[], text: string) {
  const t = shapes.find((s) => s.type === "text" && s.data.text === text)!.data as { x: number; y: number; fontSize: number };
  return { left: t.x, top: t.y, right: t.x + text.length * t.fontSize * 0.55, bottom: t.y + t.fontSize * 1.25 };
}

/** Whether two boxes share any area. */
const overlap = (a: { left: number; top: number; right: number; bottom: number }, r: Rect) =>
  a.left < r.x + r.width && r.x < a.right && a.top < r.y + r.height && r.y < a.bottom;

/** Whether a point is inside a rect's outline as the web app draws it (routing.ts polygonOf, renderer.ts cylinder). */
function within({ x, y, width: w, height: h, kind }: Rect, p: { x: number; y: number }): boolean {
  const [l, t, r, b, cx, cy] = [x, y, x + w, y + h, x + w / 2, y + h / 2];
  if (kind === "cylinder") return l <= p.x && p.x <= r && t + 2 * Math.min(h / 2, w * 0.15) <= p.y && p.y <= b;
  const s = w * 0.25;
  const corners =
    kind === "rhombus" ? [[cx, t], [r, cy], [cx, b], [l, cy]]
    : kind === "parallelogram" ? [[l + s, t], [r, t], [r - s, b], [l, b]]
    : kind === "triangle" ? [[cx, t], [r, b], [l, b]]
    : [[l, t], [r, t], [r, b], [l, b]];
  return corners.every(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!;
    return (bx! - ax!) * (p.y - ay!) - (by! - ay!) * (p.x - ax!) >= 0;
  });
}

test("a label is written in the middle of its box, in ink", () => {
  const { shapes } = toShapes([rect("api", 0, 0, { width: 160, height: 80, color: "blue", label: "API" })]);
  const text = shapes[1]!.data as { x: number; y: number; text: string; fontSize: number; color: string };
  const width = text.text.length * text.fontSize * 0.55;
  assert.equal(shapes[1]!.type, "text");
  assert.ok(Math.abs(text.x + width / 2 - 80) <= 1);
  assert.ok(Math.abs(text.y + (text.fontSize * 1.25) / 2 - 40) <= 1);
  assert.equal(text.color, "ink");
});

test("connect runs from one box's edge to the other's", () => {
  const { shapes, dropped } = toShapes([rect("a", 0, 0), rect("b", 300, 0), connect("a", "b")]);
  assert.equal(dropped, 0);
  assert.deepEqual(arrowOf(shapes), [{ x: 106, y: 50 }, { x: 294, y: 50 }]);
});

test("connect stops at a circle's outline, at any angle", () => {
  const circle: ToolCall = { name: "add_circle", args: { id: "c", x: 400, y: 400, radius: 50, color: "ink" } };
  const end = arrowOf(toShapes([rect("a", 0, 0), circle, connect("a", "c")]).shapes)[1]!;
  assert.ok(Math.abs(Math.hypot(end.x - 400, end.y - 400) - 56) <= 1.5);
});

test("connect stops at a rhombus's slanted edge, not its box", () => {
  const { shapes } = toShapes([rect("d", 0, 0, { kind: "rhombus" }), rect("b", 300, 300), connect("d", "b")]);
  const start = arrowOf(shapes)[0]!;
  assert.ok(start.x < 85 && start.y < 85, JSON.stringify(start));
});

test("connect stops at a parallelogram's leaning side, not its box", () => {
  const { shapes } = toShapes([rect("p", 0, 0, { width: 160, height: 70, kind: "parallelogram" }), rect("b", 400, 0, { height: 70 }), connect("p", "b")]);
  // level with its centre, the right side is half the slant (a quarter of 160) in from the box's edge
  assert.equal(arrowOf(shapes)[0]!.x, 160 - 20 + 6);
});

test("a connect to an unknown, repeated or overlapping shape draws nothing and is counted", () => {
  const { shapes, dropped } = toShapes([
    rect("a", 0, 0),
    rect("a", 500, 0),
    rect("b", 50, 50),
    connect("a", "nowhere"),
    connect("a", "a"),
    connect("a", "b"),
  ]);
  assert.deepEqual(shapes.map((s) => s.type), ["rect", "rect"]);
  assert.equal(dropped, 4);
});

test("kind: rectangle is a plain rect, other kinds are kept", () => {
  const { shapes } = toShapes([rect("a", 0, 0, { kind: "rectangle" }), rect("b", 200, 0, { kind: "cylinder" })]);
  assert.equal("kind" in shapes[0]!.data, false);
  assert.equal(shapes[1]!.data.kind, "cylinder");
});

test("text sizes map to font sizes", () => {
  const { shapes } = toShapes([{ name: "add_text", args: { x: 0, y: 0, text: "Title", color: "ink", size: "large" } }]);
  assert.equal(shapes[0]!.data.fontSize, 32);
});

test("a shape grows to fit its label, around where it was drawn; one that fits stays as drawn", () => {
  const { shapes } = toShapes([rect("a", 0, 0, { width: 100, height: 40, label: "Clean & Preprocess" })]);
  const a = rectsOf(shapes)[0]!;
  const label = extentOf(shapes, "Clean & Preprocess");
  assert.ok(a.x < label.left && label.right < a.x + a.width && a.y < label.top && label.bottom < a.y + a.height, JSON.stringify({ a, label }));
  assert.ok(Math.abs(a.x + a.width / 2 - 50) <= 1 && Math.abs(a.y + a.height / 2 - 20) <= 1, "around the same centre");
  const fits = rectsOf(toShapes([rect("b", 0, 200, { width: 160, height: 70, label: "Load" })]).shapes)[0];
  assert.deepEqual(fits, { x: 0, y: 200, width: 160, height: 70, color: "ink" });
});

test("every outline grows until its label is inside it", () => {
  const label = "Validate input";
  for (const kind of ["rectangle", "rhombus", "parallelogram", "triangle", "cylinder"]) {
    const { shapes } = toShapes([rect("a", 0, 0, { width: 120, height: 60, kind, label })]);
    const t = extentOf(shapes, label);
    for (const corner of [{ x: t.left, y: t.top }, { x: t.right, y: t.top }, { x: t.left, y: t.bottom }, { x: t.right, y: t.bottom }]) {
      assert.ok(within(rectsOf(shapes)[0]!, corner), `${kind}: ${JSON.stringify(corner)} is outside ${JSON.stringify(rectsOf(shapes)[0])}`);
    }
  }
  const { shapes } = toShapes([{ name: "add_circle", args: { x: 0, y: 0, radius: 30, color: "ink", label } }]);
  const t = extentOf(shapes, label);
  const radius = shapes[0]!.data.radius as number;
  assert.ok([t.left, t.right].every((x) => [t.top, t.bottom].every((y) => Math.hypot(x, y) <= radius)), `radius ${radius}`);
});

test("shapes after a grown one move along, so every gap stays as the model drew it", () => {
  const labels = ["Raw Data Sources", "Load", "Clean & Preprocess", "Chunk"];
  const { shapes, dropped } = toShapes([
    ...labels.map((label, i) => rect(`s${i}`, i * 240, 0, { width: 160, height: 70, label })),
    connect("s0", "s1"),
    connect("s1", "s2"),
    connect("s2", "s3"),
  ]);
  const boxes = rectsOf(shapes);
  const gaps = boxes.slice(1).map((b, i) => b.x - (boxes[i]!.x + boxes[i]!.width));
  assert.ok(gaps.every((gap) => Math.abs(gap - 80) <= 1), gaps.join(", "));
  assert.ok(boxes.every((b) => b.y === 0));
  assert.equal(dropped, 0);
  assert.equal(shapes.filter((s) => s.type === "arrow").length, 3);
});

test("rows stay rows and columns stay columns", () => {
  const { shapes } = toShapes([
    rect("a", 0, 0, { width: 160, height: 70, label: "Authentication Service" }),
    rect("b", 240, 0, { width: 160, height: 70, label: "B" }),
    rect("c", 0, 150, { width: 160, height: 70, label: "C" }),
    rect("d", 240, 150, { width: 160, height: 70, label: "D" }),
  ]);
  const [a, b, c, d] = rectsOf(shapes) as [Rect, Rect, Rect, Rect];
  assert.equal(b.x - (a.x + a.width), 80, "the gap the model drew");
  assert.equal(d.x, b.x, "d stays under b");
  assert.equal(c.x + c.width / 2, a.x + a.width / 2, "c stays under a");
  assert.deepEqual([a.y, b.y, c.y, d.y], [0, 0, 150, 150]);
});

test("a group stretches around what it holds, with its label along its top", () => {
  const { shapes } = toShapes([
    rect("g", 0, 0, { width: 600, height: 160, label: "Backend" }),
    rect("a", 40, 20, { width: 160, height: 70, label: "Authentication Service" }),
    rect("b", 400, 20, { width: 160, height: 70, label: "Billing" }),
  ]);
  const [g, a, b] = rectsOf(shapes) as [Rect, Rect, Rect];
  const title = extentOf(shapes, "Backend");
  for (const child of [a, b]) {
    assert.ok(g.x + 40 <= child.x && child.x + child.width + 40 <= g.x + g.width, "the margins the model drew, left and right");
    assert.ok(title.bottom + 10 <= child.y && child.y + child.height + 70 <= g.y + g.height, "below the group's label, inside its box");
  }
  assert.equal(title.top, g.y + 10);
  assert.ok(Math.abs(title.left + title.right - (2 * g.x + g.width)) <= 2, "the label is centred along the top");
});

test("a decision's Yes and No sit beside their arrows: above one that runs across, right of one that runs down", () => {
  const { shapes, dropped } = toShapes([
    rect("check", 0, 0, { width: 160, height: 70, kind: "rhombus", label: "Valid?" }),
    rect("ok", 240, 0, { width: 160, height: 70, label: "Granted" }),
    rect("no", 0, 150, { width: 160, height: 70, label: "Denied" }),
    connect("check", "ok", "Yes"),
    connect("check", "no", "No"),
  ]);
  assert.equal(dropped, 0);
  const [across, down] = shapes.filter((s) => s.type === "arrow").map((s) => s.data.points) as { x: number; y: number }[][];
  const yes = extentOf(shapes, "Yes");
  const no = extentOf(shapes, "No");
  assert.ok(Math.abs(yes.left + yes.right - (across![0]!.x + across![1]!.x)) <= 2, "Yes is centred on its arrow");
  assert.ok(yes.bottom + 10 <= across![0]!.y + 1, "above it, clear of the arrowhead");
  assert.ok(no.left >= down![0]!.x + 10 - 1, "No is right of its arrow");
  assert.ok(Math.abs(no.top + no.bottom - (down![0]!.y + down![1]!.y)) <= 2, "level with its middle");
  for (const words of [yes, no]) for (const r of rectsOf(shapes)) assert.ok(!overlap(words, r), "clear of every shape");
});

test("a gap too small for an arrow's words widens, across a row and down a column; the others keep theirs", () => {
  const { shapes } = toShapes([
    rect("a", 0, 0, { width: 160, height: 70 }),
    rect("b", 200, 0, { width: 160, height: 70 }),
    rect("c", 400, 0, { width: 160, height: 70 }),
    rect("d", 0, 100, { width: 160, height: 70 }),
    connect("a", "b", "Access granted"),
    connect("b", "c"),
    connect("a", "d", "No"),
  ]);
  const [a, b, c, d] = rectsOf(shapes) as [Rect, Rect, Rect, Rect];
  const granted = extentOf(shapes, "Access granted");
  const no = extentOf(shapes, "No");
  assert.ok(a.x + a.width + 10 <= granted.left + 1 && granted.right + 10 <= b.x + 1, "the words fit between a and b, 10 clear of each");
  assert.equal(c.x - (b.x + b.width), 40, "b to c keeps the gap the model drew");
  assert.deepEqual([a.y, b.y, c.y], [0, 0, 0], "the row stays a row");
  assert.ok(a.y + a.height + 10 <= no.top + 1 && no.bottom + 10 <= d.y + 1, "No fits between a and d");
  assert.equal(d.x, a.x, "d stays under a");
});

test("an arrow's words are kept or dropped with it, and a dropped one counts once", () => {
  const calls = [
    ...Array.from({ length: 60 }, (_, i) => rect(`b${i}`, i * 400, 0, i ? { label: `Step ${i}` } : {})),
    ...Array.from({ length: 59 }, (_, i) => connect(`b${i}`, `b${i + 1}`, "then")),
  ];
  const { shapes, dropped } = toShapes(calls);
  const count = (type: string) => shapes.filter((s) => s.type === type).length;
  // b0 has no label: it and 24 boxes each with a label, an arrow and its words make 97; one more would make 101
  assert.deepEqual([count("rect"), count("text"), count("arrow")], [25, 48, 24]);
  assert.ok(shapes.length <= MAX_DRAWN_SHAPES);
  assert.equal(dropped, 35 + 35);
});

test("the cap keeps whole shapes with the arrows between them, never all shapes and no arrows", () => {
  // a chain of 60 labelled boxes: each costs a box and its label, and joining it costs an arrow
  const calls = [
    ...Array.from({ length: 60 }, (_, i) => rect(`b${i}`, i * 200, 0, { label: `Step ${i}` })),
    ...Array.from({ length: 59 }, (_, i) => connect(`b${i}`, `b${i + 1}`)),
  ];
  const { shapes, dropped } = toShapes(calls);
  const count = (type: string) => shapes.filter((s) => s.type === type).length;
  // 33 boxes, 33 labels and the 32 arrows between them fit in 100; a 34th box would bring 3 more
  assert.deepEqual([count("rect"), count("text"), count("arrow")], [33, 33, 32]);
  assert.ok(shapes.length <= MAX_DRAWN_SHAPES);
  assert.equal(dropped, 27 + 27);
  assert.equal(shapes.at(-1)!.type, "arrow", "arrows come last, so they draw on top");
});

test("everything is in whole pixels, as the browser will store it", () => {
  const { shapes } = toShapes([
    rect("g", -50.5, -50.5, { width: 700.3, height: 300.7, label: "Group" }),
    rect("a", 0.4, 10.6, { width: 160.5, height: 70.2, label: "A" }),
    rect("p", 200.3, 0.7, { width: 99.5, height: 50.5, kind: "parallelogram", label: "Odd sized" }),
    { name: "add_circle", args: { id: "c", x: 400.7, y: 30.2, radius: 40.5, color: "ink" } },
    { name: "add_arrow", args: { from: { x: 1.2, y: 2.8 }, to: { x: 99.5, y: 3.1 }, color: "ink" } },
    connect("a", "c", "Odd words"),
  ]);
  const numbers = JSON.stringify(shapes).match(/-?\d+(\.\d+)?/g)!.map(Number);
  assert.ok(numbers.every(Number.isInteger), JSON.stringify(shapes));
});

test("a full drawing's ticket still fits in a socket shape message", () => {
  const calls = Array.from({ length: 50 }, (_, i) => rect(`b${i}`, i * 200, 0, { label: "A label of sixty characters is the longest that is allowed." }));
  const { shapes } = toShapes(calls);
  assert.equal(shapes.length, MAX_DRAWN_SHAPES);
  const owner = "00000000-0000-4000-8000-000000000001";
  const { ids, ticket } = mintGeneration({ owner, roomId: "999999999", shapes });
  const message = { type: "shape", roomId: "999999999", id: ids[0], shape: shapes[0], ticket };
  assert.ok(ClientMessageSchema.safeParse(message).success, `a ${ticket.length}-character ticket is refused`);
});

test("AI shapes use the web app's font, size, line height and outlines", () => {
  // the web app depends on no @repo package, so these are copied from its drawing code; this keeps the copies honest
  const source = (file: string) => readFileSync(join(process.cwd(), "../web/draw", file), "utf8");
  const value = (file: string, name: string) => source(file).match(new RegExp(`const ${name}\\s*=\\s*([^;]+);`))?.[1]?.trim();
  assert.equal(value("renderer.ts", "DEFAULT_FONT_FAMILY"), `'${FONT}'`);
  assert.equal(Number(value("renderer.ts", "DEFAULT_FONT_SIZE")), FONT_SIZE);
  assert.equal(Number(value("renderer.ts", "LINE_HEIGHT")), LINE_HEIGHT);
  assert.equal(Number(value("renderer.ts", "CYLINDER_CAP")), CYLINDER_CAP);
  assert.equal(Number(value("routing.ts", "PARALLELOGRAM_SLANT")), PARALLELOGRAM_SLANT);
});

test("a drawing is capped, and the rest are counted as dropped", () => {
  const many = Array.from({ length: MAX_DRAWN_SHAPES + 20 }, (_, i): ToolCall => ({
    name: "add_text",
    args: { x: i, y: 0, text: "x", color: "ink" },
  }));
  const { shapes, dropped } = toShapes(many);
  assert.equal(shapes.length, MAX_DRAWN_SHAPES);
  assert.equal(dropped, 20);
});

test("Draw asks for another round only while a shape with an id has no arrow", () => {
  const box = (id?: string): ToolCall => ({ name: "add_rect", args: { ...(id && { id }), x: 0, y: 0, width: 160, height: 70, color: "ink" } });
  const arrow = (from: string, to: string): ToolCall => ({ name: "connect", args: { from, to, color: "ink" } });
  assert.equal(allConnected([box("a"), box("b")]), false, "boxes waiting for their arrows");
  assert.equal(allConnected([box("a"), box("b"), arrow("a", "b")]), true);
  assert.equal(allConnected([box("a"), box("b"), box("c"), arrow("a", "b")]), false);
  assert.equal(allConnected([box(), { name: "add_text", args: { x: 0, y: 0, text: "Title", color: "ink" } }]), true, "nothing named, nothing to wait for");
  assert.equal(allConnected([{ name: "add_rect", args: undefined }, { name: "connect", args: null }]), true, "a broken call does not throw");
});
