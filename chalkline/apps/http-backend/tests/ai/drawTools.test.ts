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
  PAD,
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

/** Words' box, as the server estimates it: a text shape's, or a shape's own words, centred where draw/labels.ts puts them. */
function extentOf(shapes: NewShape[], text: string) {
  const t = shapes.find((s) => s.type === "text" && s.data.text === text);
  if (t) {
    const d = t.data as { x: number; y: number; fontSize: number };
    return { left: d.x, top: d.y, right: d.x + text.length * d.fontSize * 0.55, bottom: d.y + d.fontSize * 1.25 };
  }
  const { type, data } = shapes.find((s) => s.data.label === text)!;
  const d = data as Rect & { centerX: number; centerY: number };
  // a triangle's words sit at its centroid, a cylinder's below its top cap
  const below = d.kind === "triangle" ? d.height / 6 : d.kind === "cylinder" ? Math.min(d.height / 2, d.width * 0.15) : 0;
  const [cx, cy] = type === "circle" ? [d.centerX, d.centerY] : [d.x + d.width / 2, d.y + d.height / 2 + below];
  // one line per line break, as the browser keeps them
  const lines = text.split("\n");
  const [hw, hh] = [(Math.max(...lines.map((l) => l.length)) * FONT_SIZE * 0.55) / 2, (lines.length * FONT_SIZE * 1.25) / 2];
  return { left: cx - hw, top: cy - hh, right: cx + hw, bottom: cy + hh };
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

test("a box's or circle's words are part of it, not a separate text, so they move with it", () => {
  const { shapes } = toShapes([
    rect("api", 0, 0, { width: 160, height: 80, color: "blue", label: "API" }),
    { name: "add_circle", args: { id: "db", x: 400, y: 40, radius: 50, color: "ink", label: "DB" } },
  ]);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.label]), [["rect", "API"], ["circle", "DB"]]);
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
  assert.deepEqual(fits, { x: 0, y: 200, width: 160, height: 70, color: "ink", label: "Load" });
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
  // b0, then 33 boxes each joined by an arrow and its words, make 100; one more would make 103
  assert.deepEqual([count("rect"), count("text"), count("arrow")], [34, 33, 33]);
  assert.ok(shapes.length <= MAX_DRAWN_SHAPES);
  assert.equal(dropped, 26 + 26);
});

test("the cap keeps whole shapes with the arrows between them, never all shapes and no arrows", () => {
  // a chain of 60 labelled boxes: each costs one shape (its words are part of it), and joining it costs an arrow
  const calls = [
    ...Array.from({ length: 60 }, (_, i) => rect(`b${i}`, i * 200, 0, { label: `Step ${i}` })),
    ...Array.from({ length: 59 }, (_, i) => connect(`b${i}`, `b${i + 1}`)),
  ];
  const { shapes, dropped } = toShapes(calls);
  const count = (type: string) => shapes.filter((s) => s.type === type).length;
  // 50 boxes and the 49 arrows between them fit in 100; a 51st box would bring 2 more
  assert.deepEqual([count("rect"), count("text"), count("arrow")], [50, 0, 49]);
  assert.ok(shapes.length <= MAX_DRAWN_SHAPES);
  assert.equal(dropped, 10 + 10);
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
  const calls = Array.from({ length: MAX_DRAWN_SHAPES }, (_, i) => rect(`b${i}`, i * 200, 0, { label: "A label of sixty characters is the longest that is allowed." }));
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
  assert.equal(Number(value("routing.ts", "CYLINDER_CAP")), CYLINDER_CAP);
  assert.equal(Number(value("routing.ts", "PARALLELOGRAM_SLANT")), PARALLELOGRAM_SLANT);
  assert.equal(Number(value("labels.ts", "LABEL_PAD")), PAD);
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
  assert.equal(allConnected([box("a"), flowchart([step("x")])]), true, "a flowchart is whole in one call");
  assert.equal(allConnected([box("a"), { name: "tree", args: { style: "org", nodes: [{ id: "x", label: "x" }] } }]), true, "so is a tree");
});

function flowchart(nodes: object[], edges: object[] = [], extra: object = {}): ToolCall {
  return { name: "flowchart", args: { nodes, edges, ...extra } };
}
function step(id: string, extra: object = {}) {
  return { id, label: id, ...extra };
}
const chain = (n: number, label?: string) => flowchart(
  Array.from({ length: n }, (_, i) => step(`s${i}`)),
  Array.from({ length: n - 1 }, (_, i) => ({ from: `s${i}`, to: `s${i + 1}`, ...(label && { label }) }))
);
const count = (shapes: NewShape[], type: string) => shapes.filter((s) => s.type === type).length;

/** Whether a point is inside a shape's outline as the web app draws it. */
function inside({ type, data }: NewShape, p: { x: number; y: number }): boolean {
  if (type !== "circle") return within(data as Rect, p);
  const { centerX, centerY, radius } = data as { centerX: number; centerY: number; radius: number };
  return Math.hypot(p.x - centerX, p.y - centerY) <= radius;
}

test("a flowchart draws each kind of step as its outline, its words inside it, in ink unless coloured", () => {
  const kinds: [string, string, string?][] = [
    ["step", "rect"], ["decision", "rect", "rhombus"], ["start", "circle"], ["end", "circle"],
    ["input", "rect", "parallelogram"], ["output", "rect", "parallelogram"], ["database", "rect", "cylinder"],
  ];
  const nodes = kinds.map(([kind]) => ({ id: kind, label: `Check the payment ${kind}`, kind }));
  const { shapes, dropped } = toShapes([flowchart([...nodes, { id: "plain", label: "Plain", color: "blue" }])]);
  assert.equal(dropped, 0);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.kind, s.data.color]), [...kinds.map(([, type, kind]) => [type, kind, "ink"]), ["rect", undefined, "blue"]]);
  for (const shape of shapes) {
    const t = extentOf(shapes, shape.data.label as string);
    for (const corner of [{ x: t.left, y: t.top }, { x: t.right, y: t.top }, { x: t.left, y: t.bottom }, { x: t.right, y: t.bottom }]) {
      assert.ok(inside(shape, corner), `${shape.data.label}: ${JSON.stringify(corner)} is outside ${JSON.stringify(shape.data)}`);
    }
  }
});

test("a flowchart's arrows turn only at right angles, cross no step, and stop 6px short of the steps they join", () => {
  const nodes = [
    { id: "start", label: "Start", kind: "start" }, { id: "enter", label: "Enter password", kind: "input" },
    { id: "valid", label: "Valid?", kind: "decision" }, { id: "in", label: "Signed in" },
    { id: "save", label: "Sessions", kind: "database" }, { id: "end", label: "End", kind: "end" },
  ];
  const edges = [
    { from: "start", to: "enter" }, { from: "enter", to: "valid" }, { from: "valid", to: "in", label: "Yes" },
    { from: "valid", to: "enter", label: "No" }, { from: "in", to: "save" }, { from: "in", to: "end" },
  ];
  for (const direction of ["down", "right"]) {
    const { shapes, dropped } = toShapes([flowchart(nodes, edges, { direction })]);
    assert.equal(dropped, 0);
    // `within` keeps a cylinder's words under its cap; arrows meet it at its box, which its outline reaches in the middle
    const solid = (s: NewShape) => (s.data.kind === "cylinder" ? { ...s, data: { ...s.data, kind: undefined } } : s);
    const steps = new Map(nodes.map((n) => [n.id, solid(shapes.find((s) => s.data.label === n.label)!)]));
    const arrows = shapes.filter((s) => s.type === "arrow").map((s) => s.data.points as { x: number; y: number }[]);
    assert.equal(arrows.length, edges.length);
    arrows.forEach((points, i) => {
      const name = `${direction} ${edges[i]!.from}→${edges[i]!.to}`;
      for (let k = 0; k + 1 < points.length; k++) {
        const [p, q] = [points[k]!, points[k + 1]!];
        assert.ok(p.x === q.x || p.y === q.y, `${name} turns at a right angle: ${JSON.stringify(points)}`);
        for (let d = 0; d <= Math.hypot(q.x - p.x, q.y - p.y); d++) {
          const at = { x: p.x + Math.sign(q.x - p.x) * d, y: p.y + Math.sign(q.y - p.y) * d };
          assert.ok([...steps.values()].every((s) => !inside(s, at)), `${name} runs through a step at ${JSON.stringify(at)}`);
        }
      }
      // 7px back from either end is inside its step, 5px back is not
      const back = (p: { x: number; y: number }, q: { x: number; y: number }, d: number) => ({ x: p.x - Math.sign(q.x - p.x) * d, y: p.y - Math.sign(q.y - p.y) * d });
      const ends: [{ x: number; y: number }, { x: number; y: number }, NewShape][] = [
        [points[0]!, points[1]!, steps.get(edges[i]!.from)!],
        [points.at(-1)!, points.at(-2)!, steps.get(edges[i]!.to)!],
      ];
      for (const [p, q, s] of ends) assert.ok(inside(s, back(p, q, 7)) && !inside(s, back(p, q, 5)), `${name} stops 6px short: ${JSON.stringify(points)}`);
    });
    const numbers = JSON.stringify(shapes).match(/-?\d+(\.\d+)?/g)!.map(Number);
    assert.ok(numbers.every(Number.isInteger), `${direction}: whole pixels`);
  }
});

test("a flowchart runs down unless asked to run right", () => {
  for (const direction of [undefined, "right"]) {
    const { shapes } = toShapes([flowchart([step("a"), step("b"), step("c")], [{ from: "a", to: "b" }, { from: "b", to: "c" }], { direction })]);
    const centres = rectsOf(shapes).map((r) => [r.x + r.width / 2, r.y + r.height / 2] as const);
    const [along, across]: [0 | 1, 0 | 1] = direction ? [0, 1] : [1, 0];
    assert.ok(centres.every((c, i) => c[across] === centres[0]![across] && (i === 0 || c[along] > centres[i - 1]![along])), JSON.stringify(centres));
    const arrows = shapes.filter((s) => s.type === "arrow").map((s) => s.data.points as { x: number; y: number }[]);
    assert.ok(arrows.every((a) => a.length === 2), "a chain's arrows are straight");
  }
});

test("a flowchart is drawn alone: every other call, and a second flowchart, is dropped and counted", () => {
  const { shapes, dropped } = toShapes([rect("a", 0, 0), flowchart([step("x"), step("y")], [{ from: "x", to: "y" }]), flowchart([step("z")]), connect("a", "x")]);
  assert.equal(dropped, 3);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.label]), [["rect", "x"], ["rect", "y"], ["arrow", undefined]]);
});

test("a flowchart's repeated ids, edges to unknown steps, edges to themselves and repeated edges draw nothing and are counted", () => {
  const { shapes, dropped } = toShapes([
    flowchart(
      [step("a"), step("b"), step("a", { label: "again" })],
      [{ from: "a", to: "b" }, { from: "a", to: "b", label: "twice" }, { from: "a", to: "ghost" }, { from: "b", to: "b" }, { from: "b", to: "a" }]
    ),
  ]);
  assert.equal(dropped, 4);
  assert.deepEqual([count(shapes, "rect"), count(shapes, "arrow"), count(shapes, "text")], [2, 2, 0], "a→b, and b→a back");
});

test("a flowchart past the cap keeps whole steps in order, with the arrows and words between them", () => {
  const { shapes, dropped } = toShapes([chain(120, "then")]);
  // 34 steps and the 33 arrows between them, each with its words, make 100
  assert.deepEqual([count(shapes, "rect"), count(shapes, "arrow"), count(shapes, "text")], [34, 33, 33]);
  assert.equal(dropped, 86 + 86);
  assert.deepEqual(rectsOf(shapes).map((r) => (r as Rect & { label: string }).label), Array.from({ length: 34 }, (_, i) => `s${i}`));
});

test("a flowchart's long words are cut short, never splitting an emoji", () => {
  const { shapes } = toShapes([flowchart([step("a", { label: "🙂".repeat(100) }), step("b")], [{ from: "a", to: "b", label: "x".repeat(100) }])]);
  assert.equal(shapes[0]!.data.label, "🙂".repeat(59) + "…");
  assert.equal(shapes.find((s) => s.type === "text")!.data.text, "x".repeat(39) + "…");
});

function tree(style: "org" | "mind", nodes: object[]): ToolCall {
  return { name: "tree", args: { style, nodes } };
}
const ORG = [
  { id: "ceo", label: "Ada Park\nCEO" },
  { id: "cto", label: "CTO", parent: "ceo" },
  { id: "coo", label: "Chief operating officer", parent: "ceo" },
  { id: "web", label: "Web", parent: "cto" },
  { id: "data", label: "Data", parent: "cto" },
  { id: "ops", label: "Operations", parent: "coo" },
];
const MIND = [
  { id: "ml", label: "Machine learning" },
  { id: "sup", label: "Supervised", parent: "ml" },
  { id: "uns", label: "Unsupervised", parent: "ml" },
  { id: "rl", label: "Reinforcement", parent: "ml" },
  { id: "tools", label: "Tools", parent: "ml" },
  { id: "rob", label: "Robotics", parent: "ml" },
  { id: "deep", label: "Deep", parent: "ml" },
  { id: "reg", label: "Regression", parent: "sup" },
  { id: "py", label: "Python", parent: "tools", color: "red" },
];

/** Each line's two ends sit on the outlines it joins, and it turns at right angles through no other shape. */
function joined(shapes: NewShape[], links: [string, string][], why: string) {
  const byLabel = (label: string) => shapes.find((s) => s.data.label === label)!;
  const lines = shapes.filter((s) => s.type === "line").map((s) => s.data.points as { x: number; y: number }[]);
  assert.equal(lines.length, links.length, why);
  const boxes = shapes.filter((s) => s.type !== "line");
  lines.forEach((points, i) => {
    const [from, to] = links[i]!.map(byLabel) as [NewShape, NewShape];
    const name = `${why} ${links[i]}: ${JSON.stringify(points)}`;
    // on the outline: the end is in, a pixel further along the line is out
    const on = (p: { x: number; y: number }, q: { x: number; y: number }) => ({ x: p.x + Math.sign(q.x - p.x), y: p.y + Math.sign(q.y - p.y) });
    assert.ok(inside(from, points[0]!) && !inside(from, on(points[0]!, points[1]!)), `${name} meets ${links[i]![0]}`);
    assert.ok(inside(to, points.at(-1)!) && !inside(to, on(points.at(-1)!, points.at(-2)!)), `${name} meets ${links[i]![1]}`);
    for (let k = 0; k + 1 < points.length; k++) {
      const [p, q] = [points[k]!, points[k + 1]!];
      assert.ok(p.x === q.x || p.y === q.y, `${name} turns at right angles`);
      for (let d = 1; d < Math.hypot(q.x - p.x, q.y - p.y); d++) {
        const at = { x: p.x + Math.sign(q.x - p.x) * d, y: p.y + Math.sign(q.y - p.y) * d };
        assert.ok(boxes.every((s) => !inside(s, at)), `${name} runs through a shape at ${JSON.stringify(at)}`);
      }
    }
  });
}

test("an org chart is boxes with their words inside, a name and role on two lines, joined by ink lines that meet each outline", () => {
  const { shapes, dropped } = toShapes([tree("org", ORG)]);
  assert.equal(dropped, 0);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.color]), [...ORG.map(() => ["rect", "ink"]), ...ORG.slice(1).map(() => ["line", "ink"])]);
  for (const shape of shapes.filter((s) => s.type === "rect")) {
    const t = extentOf(shapes, shape.data.label as string);
    for (const corner of [{ x: t.left, y: t.top }, { x: t.right, y: t.bottom }]) assert.ok(inside(shape, corner), `${shape.data.label} fits its box`);
  }
  assert.equal(rectsOf(shapes)[0]!.height, 2 * 25 + 2 * PAD, "two lines of words");
  // breadth first: the CEO, the two reports, then theirs
  joined(shapes, [["CTO", "Ada Park\nCEO"], ["Chief operating officer", "Ada Park\nCEO"], ["Web", "CTO"], ["Data", "CTO"], ["Operations", "Chief operating officer"]].map(([c, p]) => [p!, c!]), "org");
});

test("a mind map's topic is a circle in the middle; each main branch takes the next colour, unless one is given, and the topic's lines stay ink", () => {
  const { shapes, dropped } = toShapes([tree("mind", MIND)]);
  assert.equal(dropped, 0);
  const color = (label: string) => shapes.find((s) => s.data.label === label)!.data.color;
  assert.deepEqual(shapes[0]!.type, "circle");
  assert.deepEqual([shapes[0]!.data.centerX, shapes[0]!.data.centerY], [0, 0]);
  assert.deepEqual(MIND.map((n) => color(n.label)), ["ink", "blue", "green", "amber", "purple", "red", "blue", "blue", "red"], "a sixth branch starts the colours again");
  const lines = shapes.filter((s) => s.type === "line");
  assert.deepEqual(lines.map((l) => l.data.color), ["ink", "ink", "ink", "ink", "ink", "ink", "blue", "purple"], "Python's line is its branch's, not its own colour");
  joined(shapes, MIND.slice(1).map((n) => [MIND.find((m) => m.id === n.parent)!.label, n.label] as [string, string]), "mind");
  const side = (label: string) => Math.sign((shapes.find((s) => s.data.label === label)!.data as Rect).x);
  assert.deepEqual(MIND.slice(1, 7).map((n) => side(n.label)), [1, 1, 1, -1, -1, -1], "the first branches go right");
});

test("a tree's repeated ids are dropped and counted; a stray root, an unknown parent or a cycle still hangs from the top", () => {
  const { shapes, dropped } = toShapes([
    tree("org", [
      { id: "top", label: "Top" },
      { id: "a", label: "A", parent: "top" },
      { id: "a", label: "Again", parent: "top" },
      { id: "stray", label: "Stray" },
      { id: "lost", label: "Lost", parent: "ghost" },
      { id: "x", label: "X", parent: "y" },
      { id: "y", label: "Y", parent: "x" },
    ]),
  ]);
  assert.equal(dropped, 1);
  assert.deepEqual([count(shapes, "rect"), count(shapes, "line")], [6, 5]);
  joined(shapes, [["Top", "A"], ["Top", "Stray"], ["Top", "Lost"], ["Top", "X"], ["X", "Y"]], "cleaned");
});

test("a tree past the cap keeps the nodes nearest the top, each with the line up to it", () => {
  const nodes = Array.from({ length: 120 }, (_, i) => ({ id: `n${i}`, label: `n${i}`, ...(i > 0 && { parent: `n${Math.floor((i - 1) / 3)}` }) }));
  const { shapes, dropped } = toShapes([tree("org", nodes)]);
  // the top and 49 more, each with its line, make 99
  assert.deepEqual([count(shapes, "rect"), count(shapes, "line")], [50, 49]);
  assert.equal(dropped, 70, "a node and its line are one node to the model");
  assert.deepEqual(rectsOf(shapes).map((r) => (r as Rect & { label: string }).label), nodes.slice(0, 50).map((n) => n.label));
});

test("a tree is drawn alone, like a flowchart: the first diagram wins", () => {
  const { shapes, dropped } = toShapes([rect("a", 0, 0), tree("mind", [{ id: "t", label: "Topic" }]), flowchart([step("x")])]);
  assert.equal(dropped, 2);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.label]), [["circle", "Topic"]]);
});

function sequence(participants: object[], messages: object[] = []): ToolCall {
  return { name: "sequence", args: { participants, messages } };
}
const who = (id: string, extra: object = {}) => ({ id, label: id, ...extra });

test("a sequence diagram is boxes with dashed lifelines under them, and ink arrows between lifelines with their words above; replies are dashed", () => {
  const { shapes, dropped } = toShapes([
    sequence([who("Shopper"), who("API", { color: "blue" }), who("Payments")], [
      { from: "Shopper", to: "API", label: "Buy" },
      { from: "API", to: "Payments", label: "Charge" },
      { from: "Payments", to: "API", label: "OK", reply: true },
      { from: "API", to: "API", label: "Save" },
      { from: "API", to: "Shopper" },
    ]),
  ]);
  assert.equal(dropped, 0);
  assert.deepEqual(shapes.map((s) => [s.type, s.data.color, s.data.dashed]), [
    ["rect", "ink", undefined], ["rect", "blue", undefined], ["rect", "ink", undefined],
    ["line", "ink", true], ["line", "ink", true], ["line", "ink", true],
    ["arrow", "ink", undefined], ["text", "ink", undefined], ["arrow", "ink", undefined], ["text", "ink", undefined],
    ["arrow", "ink", true], ["text", "ink", undefined], ["arrow", "ink", undefined], ["text", "ink", undefined],
    ["arrow", "ink", undefined],
  ]);
  const boxes = rectsOf(shapes);
  const lifelines = shapes.filter((s) => s.type === "line").map((s) => s.data.points as { x: number; y: number }[]);
  lifelines.forEach(([top, bottom], i) => {
    const b = boxes[i]!;
    assert.deepEqual(top, { x: b.x + b.width / 2, y: b.y + b.height }, "a lifeline drops from the middle of its box's bottom");
    assert.ok(bottom!.x === top!.x && bottom!.y > top!.y);
  });
  const arrows = shapes.filter((s) => s.type === "arrow").map((s) => s.data.points as { x: number; y: number }[]);
  const lifeline = (name: string) => lifelines[["Shopper", "API", "Payments"].indexOf(name)]![0]!.x;
  assert.deepEqual(arrows[0]!.map((p) => p.x), [lifeline("Shopper"), lifeline("API")]);
  assert.deepEqual(arrows[2]!.map((p) => p.x), [lifeline("Payments"), lifeline("API")], "a reply runs back");
  assert.equal(arrows[3]!.length, 4, "a message to yourself loops");
  for (const [text, k] of [["Buy", 0], ["Charge", 1], ["OK", 2]] as const) {
    const t = extentOf(shapes, text);
    assert.ok(t.bottom <= arrows[k]![0]!.y && t.left >= Math.min(...arrows[k]!.map((p) => p.x)), `${text} sits above its arrow`);
  }
  const numbers = JSON.stringify(shapes).match(/-?\d+(\.\d+)?/g)!.map(Number);
  assert.ok(numbers.every(Number.isInteger), "whole pixels");
});

test("a sequence's repeated participants and messages to unknown ones draw nothing and are counted", () => {
  const { shapes, dropped } = toShapes([
    sequence([who("a"), who("b"), who("a", { label: "again" })], [{ from: "a", to: "ghost", label: "x" }, { from: "b", to: "a", label: "y" }]),
  ]);
  assert.equal(dropped, 2);
  assert.deepEqual([count(shapes, "rect"), count(shapes, "line"), count(shapes, "arrow"), count(shapes, "text")], [2, 2, 1, 1]);
});

test("a sequence past the cap keeps every participant, then its messages in order", () => {
  const people = Array.from({ length: 8 }, (_, i) => who(`p${i}`));
  const messages = Array.from({ length: 50 }, (_, i) => ({ from: `p${i % 8}`, to: `p${(i + 1) % 8}`, label: `m${i}` }));
  const { shapes, dropped } = toShapes([sequence(people, messages)]);
  // 8 boxes and their lifelines, then 42 messages with their words, make 100
  assert.deepEqual([count(shapes, "rect"), count(shapes, "line"), count(shapes, "arrow"), count(shapes, "text")], [8, 8, 42, 42]);
  assert.equal(dropped, 8);
  assert.deepEqual(shapes.filter((s) => s.type === "text").map((s) => s.data.text), messages.slice(0, 42).map((m) => m.label));
});

test("a sequence is drawn alone too", () => {
  const { shapes, dropped } = toShapes([sequence([who("a")]), tree("org", [{ id: "t", label: "Top" }]), rect("r", 0, 0)]);
  assert.equal(dropped, 2);
  assert.deepEqual(shapes.map((s) => s.type), ["rect", "line"]);
});
