import { test } from "node:test";
import assert from "node:assert/strict";
import { LABEL_PAD, labelArea, labelLayout, wrapLines, type Labelled } from "../../draw/labels.ts";
import { CYLINDER_CAP, polygonOf, type RectKind } from "../../draw/routing.ts";
import { isDrawable } from "../../draw/shapeGuard.ts";

// every character 10 wide, counted by code point as a canvas draws it
const measure = (text: string) => Array.from(text).length * 10;
const LINE = 25; // the default 20px font at the renderer's 1.25 line height

const rect = (extra: Partial<Extract<Labelled, { type: "rect" }>> = {}): Labelled => ({
  type: "rect", id: "r", x: 0, y: 0, width: 400, height: 240, color: "ink", ...extra,
});
const circle = (radius: number, label?: string): Labelled => ({
  type: "circle", id: "c", centerX: 0, centerY: 0, radius, color: "ink", ...(label && { label }),
});

/** Whether a point is inside a shape's outline as the renderer draws it. */
function inside(shape: Labelled, p: { x: number; y: number }): boolean {
  if (shape.type === "circle") return Math.hypot(p.x - shape.centerX, p.y - shape.centerY) <= shape.radius;
  const { x, y, width: w, height: h, kind } = shape;
  if (kind === "cylinder") return x <= p.x && p.x <= x + w && y + 2 * Math.min(h / 2, w * CYLINDER_CAP) <= p.y && p.y <= y + h;
  const corners = polygonOf(kind, x, y, w, h) ?? [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  return corners.every((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
  });
}

test("wrapLines breaks at spaces, keeps blank lines and drops extra spaces", () => {
  assert.deepEqual(wrapLines("one two  three\n\nfour ", 75, measure), ["one two", "three", "", "four"]);
});

test("wrapLines breaks a word only when it alone is too wide, and never inside an emoji", () => {
  assert.deepEqual(wrapLines("abcdefghij", 40, measure), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrapLines("🚀🚀🚀", 20, measure), ["🚀🚀", "🚀"]);
});

test("labelArea centres words in a box, whichever way it was dragged out", () => {
  const area = { cx: 200, cy: 120, width: 400 - 2 * LABEL_PAD };
  assert.deepEqual(labelArea(rect(), 1, LINE), area);
  assert.deepEqual(labelArea(rect({ x: 400, y: 240, width: -400, height: -240 }), 1, LINE), area);
});

test("labelArea puts a triangle's words at its centroid and a cylinder's below its top cap", () => {
  assert.equal(labelArea(rect({ kind: "triangle" }), 1, LINE).cy, 120 + 240 / 6);
  assert.equal(labelArea(rect({ kind: "cylinder" }), 1, LINE).cy, 120 + 400 * CYLINDER_CAP);
});

test("a rhombus just big enough for one line by the server's rule holds exactly that line", () => {
  // drawTools.ts grows a rhombus until (words + padding) / width + (line + padding) / height reaches 1
  const words = 100;
  const shape = rect({ kind: "rhombus", width: (words + 2 * LABEL_PAD) / 0.5, height: (LINE + 2 * LABEL_PAD) / 0.5 });
  assert.ok(Math.abs(labelArea(shape, 1, LINE).width - words) < 1e-9);
});

test("words laid out in any outline stay inside it, wrapping where it narrows", () => {
  const label = "Check that the user is signed in";
  const kinds: (RectKind | undefined)[] = [undefined, "rhombus", "parallelogram", "triangle", "cylinder"];
  for (const shape of [...kinds.map((kind) => rect({ kind, label })), circle(150, label)]) {
    const { lines, cx, top } = labelLayout(shape, measure, LINE);
    assert.equal(lines.join(" "), label);
    lines.forEach((line, i) => {
      const [left, right] = [cx - measure(line) / 2, cx + measure(line) / 2];
      const [upper, lower] = [top + i * LINE, top + (i + 1) * LINE];
      for (const p of [{ x: left, y: upper }, { x: right, y: upper }, { x: left, y: lower }, { x: right, y: lower }]) {
        assert.ok(inside(shape, p), `${shape.type} ${"kind" in shape ? shape.kind : ""}: "${line}" reaches ${JSON.stringify(p)}`);
      }
    });
  }
});

test("a shape too small for its words wraps them a few characters a line, centred on it", () => {
  const { lines, cx, top } = labelLayout(rect({ width: 10, height: 10, label: "Hello world" }), measure, LINE);
  assert.deepEqual(lines, ["Hello", "world"]);
  assert.deepEqual([cx, top], [5, 5 - LINE]);
});

test("a box or circle holds its words only as text", () => {
  assert.ok(isDrawable(rect({ label: "API" })));
  assert.ok(isDrawable(rect()));
  assert.ok(!isDrawable({ ...rect(), label: 5 }));
  assert.ok(!isDrawable({ ...circle(10), label: { text: "x" } }));
});
