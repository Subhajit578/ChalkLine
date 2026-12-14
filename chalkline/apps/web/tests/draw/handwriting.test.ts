import { test } from "node:test";
import assert from "node:assert/strict";
import type { Shape } from "../../draw/Game";
import { firstNotes, HANDWRITING_NOTES, HANDWRITING_STROKES, MIN_NOTE_GAP, noteScale, notesOf, type Note } from "../../draw/handwriting.ts";
import { arrow, boxOf, line, rect, text } from "./board.ts";
import { seeded } from "./seeded.ts";

/** A pencil stroke whose box is exactly this. */
const stroke = (id: string, x: number, y: number, w: number, h: number, color = "ink"): Shape =>
  ({ type: "pencil", id, color, points: [{ x, y }, { x: x + w, y: y + h }] }) as Shape;

/**
 * A line of print handwriting, one stroke a letter: `size` is the height of
 * a letter like "a", written from (x, y) down. Tall letters rise 0.7 above
 * it and tailed ones hang 0.7 below, i and j get a dot, t and f a crossbar,
 * and a space is a letter's width.
 */
function written(id: string, words: string, x: number, y: number, size: number, color = "ink"): Shape[] {
  const strokes: Shape[] = [];
  [...words].forEach((letter, i) => {
    const left = x + i * size * 0.8;
    if (letter === " ") return;
    const rise = /[bdfhkltA-Z0-9]/.test(letter) ? 0.7 * size : 0;
    const tail = /[gjpqy]/.test(letter) ? 0.7 * size : 0;
    strokes.push(stroke(`${id}${i}`, left, y - rise, size * 0.6, size + rise + tail, color));
    if (/[ij]/.test(letter)) strokes.push(stroke(`${id}${i}dot`, left + size * 0.25, y - size * 0.4, 2, 2, color));
    if (/[tf]/.test(letter)) strokes.push(stroke(`${id}${i}bar`, left, y + size * 0.1, size * 0.6, 1, color));
  });
  return strokes;
}

/** Block capitals the way a pen makes them: E is an upright and three bars, T a bar and an upright, H two uprights and a bar. */
function capitals(id: string, words: string, x: number, y: number, size: number): Shape[] {
  const strokes: Shape[] = [];
  [...words].forEach((letter, i) => {
    const left = x + i * size * 0.8;
    const wide = size * 0.6;
    const upright = (at: number, n: number) => strokes.push(stroke(`${id}${i}u${n}`, left + at, y, 1, size));
    const bar = (at: number, n: number) => strokes.push(stroke(`${id}${i}b${n}`, left, y + at, wide, 1));
    if (letter === "E") [upright(0, 0), bar(0, 0), bar(size / 2, 1), bar(size - 1, 2)];
    else if (letter === "F") [upright(0, 0), bar(0, 0), bar(size / 2, 1)];
    else if (letter === "T") [bar(0, 0), upright(wide / 2, 0)];
    else if (letter === "H") [upright(0, 0), upright(wide - 1, 1), bar(size / 2, 0)];
    else if (letter !== " ") strokes.push(stroke(`${id}${i}`, left, y, wide, size));
  });
  return strokes;
}

const ids = (note: Note) => note.strokes.map((s) => s.id).sort();
const read = (shapes: Shape[]) => notesOf(shapes, boxOf);

test("letters join into words and words on a line into one note", () => {
  const strokes = written("a", "buy milk", 100, 100, 20);
  const notes = read(strokes);
  assert.equal(notes.length, 1);
  assert.deepEqual(ids(notes[0]!), strokes.map((s) => s.id).sort());
  // the box is the strokes' own: from the b's top to the y's tail
  assert.deepEqual(notes[0]!.box, { x: 100, y: 86, width: 7 * 16 + 12, height: 48 });
});

test("lines written under each other are one note, three letter heights apart as people write them", () => {
  const strokes = [...written("a", "buy milk", 0, 0, 20), ...written("b", "and eggs", 0, 60, 20), ...written("c", "then tea", 0, 120, 20)];
  assert.deepEqual(read(strokes).map((n) => n.strokes.length), [strokes.length]);
});

test("two notes apart stay two: a few letters' width beside each other, or a blank line below", () => {
  const first = written("a", "buy milk", 0, 0, 20);
  const beside = written("b", "call home", 124 + 60, 0, 20);
  const below = written("c", "pay rent", 0, 140, 20);
  const notes = read([...beside, ...first, ...below]);
  assert.deepEqual(notes.map(ids), [ids({ strokes: first } as Note), ids({ strokes: beside } as Note), ids({ strokes: below } as Note)]);
  // far apart, of course
  assert.equal(read([...first, ...written("d", "far away", 900, 700, 20)]).length, 2);
});

test("reading order: rows from the top, each from the left, though a note on the right starts a little higher", () => {
  const notes = read([
    ...written("br", "last", 600, 400, 20),
    ...written("tr", "second", 600, 95, 20),
    ...written("bl", "third", 0, 405, 20),
    ...written("tl", "first", 0, 100, 20),
  ]);
  assert.deepEqual(notes.map((n) => n.strokes[0]!.id.slice(0, 2)), ["tl", "tr", "bl", "br"]);
  // a tall note is read before the short ones beside it, which follow from the top
  const tall = [...written("t", "one", 0, 0, 20), ...written("u", "two", 0, 60, 20), ...written("v", "six", 0, 120, 20)];
  const beside = read([...written("y", "low", 500, 130, 20), ...tall, ...written("x", "high", 500, 10, 20)]);
  assert.deepEqual(beside.map((n) => n.strokes[0]!.id[0]), ["t", "x", "y"]);
});

test("a lone dot far away is a note of its own, and its box is never empty", () => {
  const notes = read([...written("a", "buy milk", 0, 0, 20), stroke("dot", 700, 300, 0, 0), stroke("dash", 700, 600, 30, 0)]);
  assert.equal(notes.length, 3);
  assert.deepEqual(notes[1], { strokes: [notes[1]!.strokes[0]], box: { x: 700, y: 300, width: 1, height: 1 }, color: "ink" });
  assert.deepEqual(notes[2]!.box, { x: 700, y: 600, width: 30, height: 1 });
});

test("only pencil strokes are handwriting: a box, text, line or arrow in the selection is left out", () => {
  const strokes = written("a", "buy milk", 0, 0, 20);
  const notes = read([rect("box", -20, -40, 200, 100), ...strokes, text("typed", 0, 10, "typed already"), line("l", [0, 40], [120, 40]), arrow("ar", [0, 50], [120, 50])]);
  assert.equal(notes.length, 1);
  assert.deepEqual(ids(notes[0]!), strokes.map((s) => s.id).sort());
  assert.deepEqual(read([rect("box", 0, 0, 10, 10), text("t", 0, 0, "words")]), []);
  assert.deepEqual(read([]), []);
});

test("block capitals stay one note: their bars have no height, so the writing's size is read from the taller strokes", () => {
  const strokes = [...capitals("a", "FEE THE TEE", 0, 0, 40), ...capitals("b", "THE FEE", 0, 70, 40)];
  const flat = strokes.filter((s) => boxOf(s).bottom - boxOf(s).top <= 1).length;
  assert.ok(flat > strokes.length / 2, "most of these strokes are bars");
  assert.equal(read(strokes).length, 1);
  // and three bars alone still join, by the least gap any writing gets
  assert.equal(read([stroke("a", 0, 0, 30, 0), stroke("b", 0, 2 * MIN_NOTE_GAP, 30, 0), stroke("c", 0, 4 * MIN_NOTE_GAP, 30, 0)]).length, 1);
  assert.equal(read([stroke("a", 0, 0, 30, 0), stroke("b", 0, 2 * MIN_NOTE_GAP + 1, 30, 0)]).length, 2);
});

test("the same writing groups the same at any size", () => {
  const page = (size: number) => [
    ...written("a", "buy milk", 0, 0, size),
    ...written("b", "and eggs", 0, 3 * size, size),
    ...written("c", "call home", 15 * size, 0, size),
    ...written("d", "pay rent", 0, 9 * size, size),
  ];
  const groups = (size: number) => read(page(size)).map(ids);
  assert.equal(groups(20).length, 3);
  for (const size of [8, 14, 33, 60, 150]) assert.deepEqual(groups(size), groups(20), `at ${size}px`);
});

test("a note takes the colour most of its strokes have", () => {
  const strokes = [...written("a", "buy", 0, 0, 20, "blue"), ...written("b", "milk", 60, 0, 20, "red")];
  assert.equal(read(strokes)[0]!.color, "red");
  assert.equal(read([stroke("a", 0, 0, 10, 20, "green"), stroke("b", 14, 0, 10, 20, "amber")])[0]!.color, "green", "a tie goes to the first");
});

test("on random strokes: the notes are exactly the groups that touching boxes make, each stroke in one", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const random = seeded(seed);
    const strokes = Array.from({ length: 5 + Math.floor(random() * 120) }, (_, i) =>
      stroke(`s${i}`, random() * 1500, random() * 900, random() * 60, random() < 0.3 ? random() * 3 : 10 + random() * 40)
    );
    const boxes = strokes.map(boxOf);
    const heights = boxes.map((b) => b.bottom - b.top).sort((a, b) => a - b);
    const reach = 2 * Math.max(MIN_NOTE_GAP, 0.6 * heights[Math.ceil((heights.length - 1) * 0.75)]!);
    // the slow way: flood from each stroke not yet in a group
    const seen = new Set<number>();
    const expected: string[][] = [];
    for (let start = 0; start < strokes.length; start++) {
      if (seen.has(start)) continue;
      const group = [start];
      seen.add(start);
      for (const i of group) {
        boxes.forEach((b, j) => {
          const a = boxes[i]!;
          if (seen.has(j) || b.left > a.right + reach || a.left > b.right + reach || b.top > a.bottom + reach || a.top > b.bottom + reach) return;
          seen.add(j);
          group.push(j);
        });
      }
      expected.push(group.map((i) => strokes[i]!.id).sort());
    }
    const key = (groups: string[][]) => groups.map((g) => g.join()).sort();
    assert.deepEqual(key(read(strokes).map(ids)), key(expected), `seed ${seed}`);
  }
});

const noteOf = (strokes: number): Note => ({ strokes: Array.from({ length: strokes }, (_, i) => stroke(`s${i}`, 0, 0, 1, 1)), box: { x: 0, y: 0, width: 1, height: 1 }, color: "ink" });

test("one request takes the first notes in reading order: at most eight, and no more strokes than one Undo can put back", () => {
  const eleven = Array.from({ length: 11 }, () => noteOf(5));
  assert.deepEqual(firstNotes(eleven), eleven.slice(0, HANDWRITING_NOTES));
  assert.equal(HANDWRITING_NOTES, 8);
  const heavy = [noteOf(100), noteOf(HANDWRITING_STROKES - 100), noteOf(1), noteOf(1)];
  assert.deepEqual(firstNotes(heavy), heavy.slice(0, 2));
  assert.deepEqual(firstNotes([noteOf(HANDWRITING_STROKES)]).length, 1);
  // the first alone is too much: nothing is taken, and the panel says why
  assert.deepEqual(firstNotes([noteOf(HANDWRITING_STROKES + 1), noteOf(3)]), []);
  assert.deepEqual(firstNotes([]), []);
});

test("a note's picture is drawn about 1,024 pixels on its long edge, never under half size or over three times", () => {
  assert.equal(noteScale(512, 100), 2);
  assert.equal(noteScale(100, 1024), 1);
  assert.equal(noteScale(49, 49), 3);
  assert.equal(noteScale(2048, 300), 0.5);
  assert.equal(noteScale(9000, 4000), 0.5);
});

test("3,000 strokes are grouped in well under a frame or two", () => {
  const random = seeded(3);
  const strokes = Array.from({ length: 3000 }, (_, i) => stroke(`s${i}`, random() * 6000, random() * 4000, 10 + random() * 20, 10 + random() * 30));
  read(strokes);
  const started = performance.now();
  const notes = read(strokes);
  const took = performance.now() - started;
  assert.equal(notes.reduce((n, note) => n + note.strokes.length, 0), 3000);
  assert.ok(took < 100, `took ${took.toFixed(1)}ms`);
});
