import { test } from "node:test";
import assert from "node:assert/strict";
import { withWords, wordsOf } from "../../draw/words.ts";
import { labelLayout, type Labelled } from "../../draw/labels.ts";
import type { Shape } from "../../draw/Game";

// every character 10 wide; the default 20px font at the renderer's 1.25 line height
const measure = (text: string) => Array.from(text).length * 10;
const LINE = 25;

const box = (extra: Partial<Extract<Shape, { type: "rect" }>> = {}): Shape => ({ type: "rect", id: "r", x: 0, y: 0, width: 100, height: 60, color: "ink", label: "Cart", ...extra });

test("a box grows taller around its middle to fit longer words, and then they fit", () => {
  const text = "Añadir al carrito de la compra";
  const grown = withWords(box(), text, measure, LINE) as Extract<Shape, { type: "rect" }>;
  assert.equal(grown.label, text);
  assert.equal(grown.width, 100);
  assert.ok(grown.height > 60);
  assert.equal(grown.y + grown.height / 2, 30);
  assert.deepEqual(withWords(grown, text, measure, LINE), grown);
  // drawn upward, stored with a negative height: the same middle
  const up = withWords(box({ y: 60, height: -60 }), text, measure, LINE) as Extract<Shape, { type: "rect" }>;
  assert.equal(up.y + up.height / 2, 30);
  assert.equal(up.height, grown.height);
});

test("a circle grows wider around its centre to fit longer words", () => {
  const circle: Shape = { type: "circle", id: "c", centerX: 50, centerY: 50, radius: 50, color: "ink", label: "Start" };
  const text = "Iniciar la sesión del usuario";
  const grown = withWords(circle, text, measure, LINE) as Extract<Shape, { type: "circle" }>;
  assert.ok(grown.radius > 50);
  assert.equal(grown.centerX, 50);
  assert.equal(grown.centerY, 50);
  assert.deepEqual(withWords(grown, text, measure, LINE), grown);
});

/** No word was broken across lines to fit. */
const whole = (shape: Shape, text: string) => {
  const words = new Set(text.split(" "));
  return labelLayout(shape as Labelled, measure, LINE).lines.every((line) => line.split(" ").every((w) => words.has(w)));
};

test("a small circle whose short word fit still grows for longer words, until no word is broken", () => {
  // one line of "End" fits a 40 radius, though the room for it is under minLabelWidth
  const end: Shape = { type: "circle", id: "e", centerX: 0, centerY: 0, radius: 40, color: "ink", label: "End" };
  const grown = withWords(end, "[Spanish] End", measure, LINE) as Extract<Shape, { type: "circle" }>;
  assert.ok(grown.radius > 40);
  assert.ok(whole(grown, "[Spanish] End"));
});

test("a diamond grows both ways, keeping its shape, until no word is broken", () => {
  const diamond = box({ width: 160, height: 100, kind: "rhombus", label: "Valid?" });
  const grown = withWords(diamond, "[Spanish] Valid?", measure, LINE) as Extract<Shape, { type: "rect" }>;
  assert.ok(grown.height > 100);
  assert.equal(grown.width / grown.height, 1.6);
  assert.equal(grown.x + grown.width / 2, 80);
  assert.equal(grown.y + grown.height / 2, 50);
  assert.ok(whole(grown, "[Spanish] Valid?"));
});

test("a box grows wider around its middle only for a word wider than it", () => {
  const grown = withWords(box({ label: "Login" }), "Anmeldeformular", measure, LINE) as Extract<Shape, { type: "rect" }>;
  assert.equal(grown.width, 170);
  assert.equal(grown.x + grown.width / 2, 50);
  assert.equal(grown.height, 60);
  assert.ok(whole(grown, "Anmeldeformular"));
});

test("words that still fit change no size, and words that never fit are left to the drawer", () => {
  assert.deepEqual(withWords(box({ label: "teh cart" }), "the cart", measure, LINE), box({ label: "the cart" }));
  const tiny = box({ height: 20, label: "Checkout page" });
  assert.deepEqual(withWords(tiny, "Página de pago y envío", measure, LINE), { ...tiny, label: "Página de pago y envío" });
});

test("a text shape changes only its text; a shape without words isn't touched", () => {
  const note: Shape = { type: "text", id: "t", x: 5, y: 6, text: "recieve", fontSize: 20, fontFamily: "Inter", color: "ink" };
  assert.deepEqual(withWords(note, "receive", measure, LINE), { ...note, text: "receive" });
  const line: Shape = { type: "line", id: "l", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], color: "ink" } as Shape;
  assert.equal(withWords(line, "anything", measure, LINE), line);
  assert.equal(wordsOf(line), null);
  assert.equal(wordsOf(box({ label: undefined })), "");
});
