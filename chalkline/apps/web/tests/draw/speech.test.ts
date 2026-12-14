import { test } from "node:test";
import assert from "node:assert/strict";
import { linesOf, utterancesOf } from "../../draw/speech.ts";
import type { Shape } from "../../draw/Game";
import { arrow, boxOf, flow, group, image, line, org, rect, sequence, text } from "./board.ts";
import { seeded } from "./seeded.ts";

const said = (shapes: Shape[], name = "Board", described?: Map<string, string>) => linesOf(shapes, boxOf, name, described).map((l) => l.text);
const pencil = (id: string): Shape => ({ type: "pencil", id, color: "ink", points: [{ x: 0, y: 900 }, { x: 40, y: 940 }] }) as Shape;

test("a flowchart is read from its start along its arrows, with the words on each branch", () => {
  const lines = linesOf(flow(), boxOf, "Login");
  assert.deepEqual(lines.map((l) => l.text), [
    "Login.",
    "Start. Leads to Enter password.",
    "Enter password. Leads to Valid?",
    "Valid? A decision. Yes: leads to Signed in. No: leads to Enter password.",
    "Signed in. Leads to End.",
    "End.",
  ]);
  // a line lights its box and the arrows it speaks of
  assert.deepEqual(lines.map((l) => l.ids), [[], ["start", "a1"], ["password", "a2"], ["valid", "a3", "a4"], ["in", "a5"], ["end"]]);
});

test("a loop with no start is read once round", () => {
  const shapes = [
    rect("a", 0, 0, 100, 50, { label: "Plan" }),
    rect("b", 300, 0, 100, 50, { label: "Build" }),
    rect("c", 300, 200, 100, 50, { label: "Test" }),
    arrow("ab", [106, 25], [294, 25]),
    arrow("bc", [350, 56], [350, 194]),
    arrow("ca", [294, 225], [50, 225], [50, 56]),
  ];
  assert.deepEqual(said(shapes, "Cycle"), ["Cycle.", "Plan. Leads to Build.", "Build. Leads to Test.", "Test. Leads to Plan."]);
});

test("boxes nothing joins come in reading order: rows top to bottom, each left to right", () => {
  const shapes = [
    rect("d", 0, 200, 100, 50, { label: "Fourth" }),
    rect("b", 300, 6, 100, 50, { label: "Second" }),
    rect("a", 0, 0, 100, 50, { label: "First" }),
    // a little higher than the others, and still the end of their row
    rect("c", 600, -8, 100, 50, { label: "Third" }),
  ];
  assert.deepEqual(said(shapes), ["Board.", "First.", "Second.", "Third.", "Fourth."]);
});

test("what the arrows reach comes before the boxes nothing joins", () => {
  const shapes = [
    rect("note", 0, -200, 100, 50, { label: "A note" }),
    rect("a", 0, 0, 100, 50, { label: "Ask" }),
    rect("b", 300, 0, 100, 50, { label: "Answer" }),
    arrow("ab", [106, 25], [294, 25]),
  ];
  assert.deepEqual(said(shapes), ["Board.", "Ask. Leads to Answer.", "Answer.", "A note."]);
  // the reading starts at the box nothing points at, even when what it points at is higher up
  const upwards = [rect("top", 0, 0, 100, 50, { label: "Result" }), rect("low", 0, 200, 100, 50, { label: "Cause" }), arrow("up", [50, 194], [50, 56])];
  assert.deepEqual(said(upwards), ["Board.", "Cause. Leads to Result.", "Result."]);
});

test("a box with no words is skipped and counted, unless something joins it", () => {
  const shapes = [rect("a", 0, 0, 100, 50, { label: "Ask" }), rect("blank", 300, 0, 100, 50), rect("alone", 0, 300, 100, 50), arrow("ab", [106, 25], [294, 25])];
  const lines = linesOf(shapes, boxOf, "Board");
  assert.deepEqual(lines.map((l) => l.text), ["Board.", "Ask. Leads to a box with no words.", "A box with no words.", "Also here: 1 box with no words."]);
  assert.deepEqual(lines.at(-1)!.ids, ["alone"]);
});

test("a group is said before the boxes it holds, and an arrow out of it leads the reading on", () => {
  assert.deepEqual(said(group(), "Shop"), ["Shop.", "A group: Checkout.", "Cart. Leads to Pay.", "Pay. Leads to Done.", "Done."]);
  // a frame with no title is still a group
  const untitled = group().filter((s) => s.id !== "title");
  assert.equal(said(untitled, "Shop")[1], "A group.");
});

test("a plain line is said once, from whichever of its boxes is read first", () => {
  assert.deepEqual(said(org(), "Team"), ["Team.", "Ada Park CEO. Joined to COO and CTO.", "COO.", "CTO. Joined to Web team.", "Web team."]);
  const labelled = [rect("a", 0, 0, 100, 50, { label: "Plan" }), rect("b", 300, 0, 100, 50, { label: "Notes" }), line("ab", [106, 25], [294, 25]), text("w", 170, 0, "see:")];
  assert.deepEqual(said(labelled), ["Board.", "Plan. see: joined to Notes.", "Notes."]);
});

test("a sequence diagram is said as who talks to whom, in order, replies and all", () => {
  const shapes = sequence(["Shopper", "API", "Bank"]).map((s) => (s.id === "m3" ? ({ ...s, dashed: true } as Shape) : s));
  const lines = linesOf(shapes, boxOf, "Checkout");
  assert.deepEqual(lines.map((l) => l.text), [
    "Checkout.",
    "A sequence diagram between Shopper, API and Bank.",
    "Shopper to API: Order.",
    "API to Bank: Charge.",
    "Bank replies to API: OK.",
    "API to itself: Save.",
  ]);
  assert.deepEqual(lines.map((l) => l.ids), [[], ["a", "b", "c"], ["m1"], ["m2"], ["m3"], ["loop"]]);
});

test("an image is said with its description when it has one, and with the words written on it", () => {
  const shapes = [image("photo", 0, 0, 80, 60), rect("cap", 200, 0, 120, 60, { label: "Caption" }), arrow("to", [194, 30], [86, 30])];
  assert.deepEqual(said(shapes, "Trip"), ["Trip.", "Caption. Leads to an image.", "An image."]);
  const described = new Map([["ab".repeat(32), "A photo of a red bridge\nat dusk."]]);
  assert.deepEqual(said(shapes, "Trip", described), ["Trip.", "Caption. Leads to an image.", "An image: A photo of a red bridge at dusk."]);
  assert.deepEqual(said([...shapes, text("on", 10, 20, "Bridge")], "Trip", described), [
    "Trip.",
    "Caption. Leads to Bridge.",
    "An image, Bridge: A photo of a red bridge at dusk.",
  ]);
});

test("loose text is read top to bottom, and the words beside an arrow to nowhere with it", () => {
  const shapes = [
    text("b", 0, 100, "Second note"),
    text("a", 0, 0, "First\nnote"),
    text("c", 300, 104, "Third"),
    arrow("stray", [0, 300], [200, 300]),
    text("w", 60, 270, "see here"),
  ];
  const lines = linesOf(shapes, boxOf, "Notes");
  assert.deepEqual(lines.map((l) => l.text), ["Notes.", "First note.", "Second note.", "Third.", "see here.", "Also here: 1 arrow that joins nothing."]);
  assert.deepEqual(lines[4]!.ids, ["stray"]);
});

test("what has no words is counted at the end", () => {
  const shapes = [
    rect("a", 0, 0, 100, 50, { label: "Only" }),
    pencil("p1"),
    pencil("p2"),
    pencil("p3"),
    arrow("s1", [500, 0], [600, 0]),
    arrow("s2", [500, 100], [600, 100]),
    line("l1", [500, 200], [600, 200]),
  ];
  const lines = linesOf(shapes, boxOf, "Board");
  assert.deepEqual(lines.map((l) => l.text), ["Board.", "Only.", "Also here: 3 freehand drawings, 2 arrows that join nothing and 1 line that joins nothing."]);
  assert.deepEqual(lines.at(-1)!.ids, ["p1", "p2", "p3", "s1", "s2", "l1"]);
  assert.deepEqual(said([pencil("p")], "Sketch"), ["Sketch.", "Here: 1 freehand drawing."]);
});

test("an empty board says so, and a selection reads only itself", () => {
  assert.deepEqual(said([], "New board"), ["New board.", "This board is empty."]);
  const picked = flow().filter((s) => ["valid", "in", "a3", "yes"].includes(s.id));
  assert.deepEqual(said(picked, "The selection"), ["The selection.", "Valid? A decision. Yes: leads to Signed in.", "Signed in."]);
});

test("every box with words is read exactly once and every line said once, whatever joins them", () => {
  for (let seed = 1; seed <= 80; seed++) {
    const random = seeded(seed);
    const n = 3 + Math.floor(random() * 14);
    const at = (i: number) => ({ x: (i % 4) * 200, y: Math.floor(i / 4) * 150 });
    const shapes: Shape[] = Array.from({ length: n }, (_, i) => rect(`b${i}`, at(i).x, at(i).y, 100, 50, { label: `Box${i}` }));
    // a frame round the top row, with or without a title
    if (random() < 0.5) shapes.push(rect("frame", -30, -40, 760, 110, random() < 0.5 ? { label: "Top row" } : {}));
    const links: string[] = [];
    for (let k = 0; k < Math.floor(random() * n * 1.5); k++) {
      const [a, b] = [Math.floor(random() * n), Math.floor(random() * n)];
      if (a === b) continue;
      const id = `l${k}`;
      links.push(id);
      const ends: [number, number][] = [[at(a).x + 50, at(a).y + 25], [at(b).x + 50, at(b).y + 25]];
      shapes.push(random() < 0.6 ? arrow(id, ...ends) : line(id, ...ends));
    }
    const lines = linesOf(shapes, boxOf, "Board");
    for (let i = 0; i < n; i++) {
      assert.equal(lines.filter((l) => l.text.startsWith(`Box${i}.`)).length, 1, `seed ${seed}: Box${i} read once`);
    }
    for (const id of links) assert.equal(lines.filter((l) => l.ids.includes(id)).length, 1, `seed ${seed}: ${id} said once`);
    const known = new Set(shapes.map((s) => s.id));
    assert.ok(lines.every((l) => l.ids.every((id) => known.has(id))), `seed ${seed}: only this board's shapes`);
    // a group comes before every box it holds
    const frame = lines.findIndex((l) => l.ids[0] === "frame");
    if (frame >= 0) for (let i = 0; i < Math.min(n, 4); i++) assert.ok(frame < lines.findIndex((l) => l.ids[0] === `b${i}`), `seed ${seed}: frame before b${i}`);
  }
});

test("a chain of 3,000 boxes is read in order, quickly", () => {
  const shapes: Shape[] = [];
  for (let i = 0; i < 3000; i++) {
    shapes.push(rect(`b${i}`, i * 200, 0, 100, 50, { label: `Step ${i}` }));
    if (i) shapes.push(arrow(`a${i}`, [(i - 1) * 200 + 106, 25], [i * 200 - 6, 25]));
  }
  const started = performance.now();
  const lines = linesOf(shapes, boxOf, "Long");
  const took = performance.now() - started;
  assert.equal(lines.length, 3001);
  assert.equal(lines[1]!.text, "Step 0. Leads to Step 1.");
  assert.equal(lines.at(-1)!.text, "Step 2999.");
  assert.ok(took < 500, `took ${took.toFixed(0)} ms`);
});

test("a long line is cut at a sentence end, else a comma, else a space, and nothing is lost", () => {
  assert.deepEqual(utterancesOf("One two. Three four, five six seven", 20), ["One two.", "Three four,", "five six seven"]);
  assert.deepEqual(utterancesOf("alpha beta gamma delta", 12), ["alpha beta", "gamma delta"]);
  assert.deepEqual(utterancesOf("Short."), ["Short."]);
  assert.deepEqual(utterancesOf("   "), []);
  // a word longer than the limit stays whole
  const url = "x".repeat(50);
  assert.deepEqual(utterancesOf(`see ${url} now`, 20), ["see", url, "now"]);

  for (let seed = 1; seed <= 200; seed++) {
    const random = seeded(seed);
    const words = Array.from({ length: 1 + Math.floor(random() * 80) }, () => {
      const word = "w".repeat(1 + Math.floor(random() * 12));
      return word + (random() < 0.15 ? "." : random() < 0.15 ? "," : "");
    });
    const text = words.join(random() < 0.2 ? "  " : " ");
    const limit = 20 + Math.floor(random() * 140);
    const pieces = utterancesOf(text, limit);
    assert.equal(pieces.join(" "), words.join(" "), `seed ${seed}: nothing lost, no word split`);
    assert.ok(pieces.every((p) => p.length <= limit && p === p.trim() && p !== ""), `seed ${seed}: every piece fits`);
  }
});
