import { test } from "node:test";
import assert from "node:assert/strict";
import { columnsFor, FRAMES_A_ROW, layoutNotes, type NoteGroup } from "../../../src/ai/layout/notes";
import { clip, wrap } from "../../../src/ai/layout/text";

type Rect = { l: number; r: number; t: number; b: number };
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const inside = (a: Rect, b: Rect) => a.l >= b.l && a.r <= b.r && a.t >= b.t && a.b <= b.b;

/** A small seeded generator, so a failing brainstorm can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("on random brainstorms: notes in their frames below the title, a grid each, nothing overlapping, a row's frames one height", () => {
  for (let seed = 1; seed <= 80; seed++) {
    const next = random(seed);
    const groups: NoteGroup[] = Array.from({ length: 1 + Math.floor(next() * 7) }, () => ({
      count: 1 + Math.floor(next() * 12),
      ...(next() < 0.8 && { title: { width: 20 + next() * 500, height: 25 } }),
    }));
    const note = { width: 180, height: 120 + 2 * Math.floor(next() * 40) };
    const out = layoutNotes(groups, note);
    const why = `seed ${seed}`;
    const frames: Rect[] = out.frames.map((f) => ({ l: f.x, r: f.x + f.width, t: f.y, b: f.y + f.height }));
    const all: Rect[] = [];
    groups.forEach((g, i) => {
      const frame = frames[i]!;
      const title = out.titles[i];
      assert.equal(title === null, g.title === undefined, `${why}: group ${i} has a title exactly when it was given one`);
      const band = title ? { l: title.x - g.title!.width / 2, r: title.x + g.title!.width / 2, t: title.y - 12.5, b: title.y + 12.5 } : null;
      if (band) assert.ok(inside(band, frame), `${why}: group ${i}'s title is inside its frame`);
      const notes = out.notes[i]!.map((p) => ({ l: p.x, r: p.x + note.width, t: p.y, b: p.y + note.height }));
      assert.equal(notes.length, g.count, `${why}: group ${i} has every note`);
      const cols = new Set(notes.map((n) => n.l)).size;
      assert.equal(cols, Math.min(g.count, columnsFor(g.count, groups.length === 1)), `${why}: group ${i} is a grid of the right width`);
      for (const n of notes) {
        assert.ok(inside(n, frame), `${why}: a note of group ${i} is inside its frame`);
        if (band) assert.ok(n.t >= band.b + 10, `${why}: a note of group ${i} is below its title`);
        for (const other of all) assert.ok(!overlaps(n, other), `${why}: notes don't overlap`);
        all.push(n);
      }
    });
    frames.forEach((f, i) => frames.slice(0, i).forEach((g) => assert.ok(!overlaps(f, g), `${why}: frames ${i} doesn't overlap another`)));
    for (let start = 0; start < frames.length; start += FRAMES_A_ROW) {
      const row = frames.slice(start, start + FRAMES_A_ROW);
      assert.equal(new Set(row.map((f) => `${f.t},${f.b}`)).size, 1, `${why}: a row's frames share their top and height`);
    }
    const placed = [...out.notes.flat(), ...out.frames.flatMap((f) => [f, { x: f.width, y: f.height }])];
    assert.ok(placed.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y)), `${why}: notes and frames are in whole pixels`);
  }
});

test("a lone group squares up; among others a group is a column of up to three across", () => {
  assert.deepEqual([1, 2, 4, 5, 10, 30].map((n) => columnsFor(n, true)), [1, 2, 2, 3, 4, 5]);
  assert.deepEqual([1, 3, 4, 8, 9, 20].map((n) => columnsFor(n, false)), [1, 1, 2, 2, 3, 3]);
});

test("text wraps like a box's words: at spaces, a long word broken, line breaks kept", () => {
  // 20px words are 11px a character, so 55px holds five
  assert.deepEqual(wrap("one two three", 55, 20), ["one", "two", "three"]);
  assert.deepEqual(wrap("abcdefghijkl", 55, 20), ["abcde", "fghij", "kl"]);
  assert.deepEqual(wrap("ab cd\n\nef", 200, 20), ["ab cd", "", "ef"]);
  assert.deepEqual(wrap("😀😀😀", 22, 20), ["😀", "😀", "😀"]);
});

test("clip cuts at a space near the end, never splitting an emoji", () => {
  assert.equal(clip("short", 10), "short");
  assert.equal(clip("the quick brown fox jumps", 12), "the quick…");
  assert.equal(clip("abcdefghijklmnop", 6), "abcde…");
  assert.equal(clip("😀".repeat(8), 4), "😀😀😀…");
});
