import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mintGeneration } from "@repo/backend-common/generation";
import { ClientMessageSchema } from "@repo/common/protocol";
import { FONT, FONT_SIZE, LINE_HEIGHT, MAX_DRAWN_SHAPES, toShapes, type NewShape } from "./drawTools";
import type { ToolCall } from "./types";

const rect = (id: string, x: number, y: number, extra: object = {}): ToolCall => ({
  name: "add_rect",
  args: { id, x, y, width: 100, height: 100, color: "ink", ...extra },
});
const connect = (from: string, to: string): ToolCall => ({ name: "connect", args: { from, to, color: "ink" } });
const arrowOf = (shapes: NewShape[]) => shapes.find((s) => s.type === "arrow")?.data.points as { x: number; y: number }[];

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
    rect("a", 0.4, 10.6, { width: 160.5, height: 70.2, label: "A" }),
    { name: "add_circle", args: { id: "c", x: 400.7, y: 30.2, radius: 40.5, color: "ink" } },
    { name: "add_arrow", args: { from: { x: 1.2, y: 2.8 }, to: { x: 99.5, y: 3.1 }, color: "ink" } },
    connect("a", "c"),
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

test("AI text uses the web app's font, size and line height", () => {
  // the web app depends on no @repo package, so these are copied from its renderer; this keeps the copies honest
  const renderer = readFileSync(join(process.cwd(), "../web/draw/renderer.ts"), "utf8");
  const value = (name: string) => renderer.match(new RegExp(`export const ${name}\\s*=\\s*([^;]+);`))?.[1]?.trim();
  assert.equal(value("DEFAULT_FONT_FAMILY"), `'${FONT}'`);
  assert.equal(Number(value("DEFAULT_FONT_SIZE")), FONT_SIZE);
  assert.equal(Number(value("LINE_HEIGHT")), LINE_HEIGHT);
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
