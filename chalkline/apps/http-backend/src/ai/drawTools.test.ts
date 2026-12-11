import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_DRAWN_SHAPES, toShapes, type NewShape } from "./drawTools";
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

test("a drawing is capped, and the rest are counted as dropped", () => {
  const many = Array.from({ length: MAX_DRAWN_SHAPES + 20 }, (_, i): ToolCall => ({
    name: "add_text",
    args: { x: i, y: 0, text: "x", color: "ink" },
  }));
  const { shapes, dropped } = toShapes(many);
  assert.equal(shapes.length, MAX_DRAWN_SHAPES);
  assert.equal(dropped, 20);
});
