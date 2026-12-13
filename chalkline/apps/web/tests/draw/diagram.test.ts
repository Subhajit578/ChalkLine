import { test } from "node:test";
import assert from "node:assert/strict";
import { diagramOf, layoutOf, type Tree } from "../../draw/diagram.ts";
import type { Shape } from "../../draw/Game";
import { arrow, boxOf, flow, group, image as picture, line, mind, mixed, org, rect, sequence, text } from "./board.ts";

const pencil = (id: string): Shape => ({ type: "pencil", id, color: "ink", points: [{ x: 0, y: 900 }, { x: 40, y: 940 }] }) as Shape;
const image = (id: string): Shape => ({ type: "image", id, x: 0, y: 1000, width: 80, height: 60, hash: "h", color: "ink" }) as Shape;
const moved = (shapes: Shape[], dx: number, prefix: string): Shape[] =>
  shapes.map((s) => {
    const id = prefix + s.id;
    if ("points" in s) return { ...s, id, points: s.points.map((p) => ({ x: p.x + dx, y: p.y })) } as Shape;
    if (s.type === "circle") return { ...s, id, centerX: s.centerX + dx };
    return { ...s, id, x: (s as { x: number }).x + dx } as Shape;
  });

test("the login flowchart reads as its steps with their shapes, and its arrows with Yes and No", () => {
  const d = diagramOf(flow(), boxOf);
  assert.deepEqual(d.nodes.map((n) => [n.id, n.ref, n.name, n.shape, n.parent]), [
    ["start", "n1", "Start", "circle", null],
    ["password", "n2", "Enter password", "parallelogram", null],
    ["valid", "n3", "Valid?", "diamond", null],
    ["in", "n4", "Signed in", "box", null],
    ["end", "n5", "End", "circle", null],
  ]);
  assert.deepEqual(d.links.map((l) => [l.from, l.to, l.label, l.directed, l.dashed]), [
    ["n1", "n2", "", true, false],
    ["n2", "n3", "", true, false],
    ["n3", "n4", "Yes", true, false],
    ["n3", "n2", "No", true, false],
    ["n4", "n5", "", true, false],
  ]);
  assert.deepEqual([d.sequences, d.loose, d.words, d.other], [[], [], [], { freehand: 0 }]);
});

test("a sequence diagram reads as participants left to right and messages top to bottom; its lines aren't loose", () => {
  const d = diagramOf(sequence(), boxOf);
  assert.deepEqual(d.nodes, []);
  assert.equal(d.sequences.length, 1);
  assert.deepEqual(d.sequences[0]!.participants.map((p) => p.id), ["a", "b", "c"]);
  assert.deepEqual(d.sequences[0]!.messages.map((m) => [m.id, m.from, m.to, m.label, m.reply]), [
    ["m1", 0, 1, "Order", false],
    ["m2", 1, 2, "Charge", false],
    ["m3", 2, 1, "OK", false],
    ["loop", 1, 1, "Save", false],
  ]);
  assert.deepEqual([d.loose, d.words], [[], []]);
});

test("participants are ordered by where they stand, and a dashed message is a reply", () => {
  const board = sequence().map((s) => (s.id === "m3" ? { ...s, dashed: true } : s.id === "a" ? { ...s, x: 600 } : s.id === "la" ? { ...s, points: [{ x: 650, y: 40 }, { x: 650, y: 280 }] } : s));
  const shifted = board.map((s) => (s.id === "m1" ? { ...s, points: [{ x: 650, y: 90 }, { x: 250, y: 90 }] } : s.id === "w1" ? { ...s, x: 420 } : s)) as Shape[];
  const [seq] = diagramOf(shifted, boxOf).sequences;
  assert.deepEqual(seq!.participants.map((p) => p.id), ["b", "c", "a"]);
  assert.deepEqual(seq!.messages.map((m) => [m.id, m.from, m.to, m.reply]), [["m1", 2, 0, false], ["m2", 0, 1, false], ["m3", 1, 0, true], ["loop", 0, 0, false]]);
});

test("two sequence diagrams on one board stay apart", () => {
  const d = diagramOf([...sequence(), ...moved(sequence(), 2000, "x")], boxOf);
  assert.deepEqual(d.sequences.map((s) => s.participants.map((p) => p.id)), [["a", "b", "c"], ["xa", "xb", "xc"]]);
  assert.deepEqual(d.sequences.map((s) => s.messages.length), [4, 4]);
});

test("a group nests its steps; free words and a stray arrow are kept; freehand is counted; an image is a node with its hash", () => {
  const d = diagramOf([...group(), arrow("stray", [626, 110], [800, 110]), text("note", 0, 600, "Remember tax"), pencil("p"), image("i")], boxOf);
  assert.deepEqual(d.nodes.map((n) => [n.ref, n.name, n.parent]), [["n1", "Checkout", null], ["n2", "Cart", "n1"], ["n3", "Pay", "n1"], ["n4", "Done", null], ["n5", "", null]]);
  assert.deepEqual([d.nodes[4]!.shape, d.nodes[4]!.hash], ["image", "h"]);
  assert.deepEqual(d.links.map((l) => [l.from, l.to]), [["n2", "n3"], ["n3", "n4"]]);
  assert.deepEqual(d.loose, [{ id: "stray", from: "n4", to: null, label: "", directed: true }]);
  assert.deepEqual(d.words, [{ id: "note", text: "Remember tax" }]);
  assert.deepEqual(d.other, { freehand: 1 });
});

test("an image is never a participant: a line hanging from it is a loose line, and exports leave it out with its arrows", () => {
  const board = [
    rect("a", 0, 0, 100, 40, { label: "Phone" }),
    picture("i", 300, 0, 100, 60),
    line("li", [350, 60], [350, 300]),
    line("la", [50, 40], [50, 300]),
    arrow("msg", [50, 200], [350, 200]),
    arrow("see", [106, 20], [294, 20]),
    rect("b", 0, 400, 100, 40, { label: "Next" }),
  ];
  const d = diagramOf(board, boxOf);
  assert.deepEqual(d.sequences, []);
  assert.deepEqual(d.links.map((l) => [l.id, l.from, l.to]), [["see", "n1", "n2"]]);
  const { layout, leftOut } = layoutOf(d);
  assert.deepEqual(layout?.kind === "flow" && layout.nodes.map((n) => n.name), ["Phone", "Next"]);
  assert.ok(leftOut.includes("1 image") && leftOut.includes("1 arrow or line to an image"), leftOut.join("; "));
});

test("a box with a line hanging from it but no messages is an ordinary box with a loose line", () => {
  const d = diagramOf([rect("a", 0, 0, 100, 40, { label: "Lonely" }), line("la", [50, 40], [50, 280])], boxOf);
  assert.deepEqual([d.nodes.map((n) => n.name), d.sequences, d.loose.map((l) => [l.id, l.from, l.to])], [["Lonely"], [], [["la", "n1", null]]]);
});

test("a box with a label and words written inside it keeps both", () => {
  const d = diagramOf([rect("api", 0, 0, 200, 100, { label: "API" }), text("note", 20, 40, "rate limited")], boxOf);
  assert.deepEqual([d.nodes[0]!.name, d.words], ["API\nrate limited", []]);
});

const layout = (shapes: Shape[]) => layoutOf(diagramOf(shapes, boxOf));
const names = (t: Tree): unknown => (t.children.length ? [t.node.name, t.children.map(names)] : t.node.name);

test("a flowchart exports top-down when its arrows mostly run down, left-to-right when they run across", () => {
  const down = layout(flow());
  assert.deepEqual([down.layout?.kind, down.layout?.kind === "flow" && down.layout.direction, down.leftOut], ["flow", "TD", []]);
  const across = layout(group());
  assert.equal(across.layout?.kind === "flow" && across.layout.direction, "LR");
});

test("plain lines hanging down from one box are an org chart, children left to right; drawn with arrows it's a flowchart", () => {
  const chart = layout(org()).layout;
  assert.equal(chart?.kind, "org");
  assert.deepEqual(chart?.kind === "org" && names(chart.tree), ["Ada Park\nCEO", [["CTO", ["Web team"]], "COO"]]);
  const arrows = org().map((s) => (s.type === "line" ? { ...s, type: "arrow" as const } : s));
  assert.equal(layout(arrows).layout?.kind, "flow");
});

test("a mind map's topic is found even when each branch has more lines than it: a circle, else the tree's middle", () => {
  for (const topic of ["circle", "box"] as const) {
    const map = layout(mind(topic)).layout;
    assert.equal(map?.kind, "mind", topic);
    assert.deepEqual(map?.kind === "mind" && names(map.tree), ["Food", [["Fruit", ["Apple", "Pear", "Plum"]], ["Veg", ["Kale", "Leek", "Okra"]]]], topic);
  }
});

test("a line with words beside it makes a tree a flowchart", () => {
  const labelled = [...org(), text("why", 1700, 270, "reports")];
  assert.equal(layout(labelled).layout?.kind, "flow");
});

test("of several diagrams the biggest is written, and the rest are named among what's left out", () => {
  const both = layout([...org(), ...mind()]);
  assert.deepEqual([both.layout?.kind, both.leftOut], ["mind", ['an org chart under "Ada Park"']]);
  const all = layout(mixed());
  assert.equal(all.layout?.kind, "flow");
  assert.deepEqual(all.leftOut, ["a sequence diagram of 3 participants", "1 arrow with a free end", "1 piece of free text", "1 freehand drawing", "1 image"]);
  assert.equal(layout(sequence()).layout?.kind, "sequence");
});

test("nothing to write: words alone, or an empty board", () => {
  assert.deepEqual(layout([text("t", 0, 0, "Just a note")]), { layout: null, leftOut: ["1 piece of free text"] });
  assert.deepEqual(layout([]), { layout: null, leftOut: [] });
});
