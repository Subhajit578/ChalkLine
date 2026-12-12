import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutSequence, type SequenceLayout, type SequenceMessage, type Size } from "../../../src/ai/layout/sequence";

type Rect = { l: number; r: number; t: number; b: number };
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const box = (width = 120, height = 50): Size => ({ width, height });
const say = (from: number, to: number, width = 100, height = 25): SequenceMessage => ({ from, to, words: { width, height } });

/** A small seeded generator, so a failing diagram can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What every sequence layout must hold. Rounding to whole pixels may cost a gap a pixel. */
function holds(people: Size[], messages: SequenceMessage[], out: SequenceLayout, why: string) {
  const boxes: Rect[] = out.boxes.map((c, i) => ({ l: c.x - people[i]!.width / 2, r: c.x + people[i]!.width / 2, t: 0, b: out.height }));
  boxes.forEach((b, i) => {
    assert.ok(out.height >= people[i]!.height && out.boxes[i]!.y === out.height / 2, `${why}: box ${i} is tall enough, in the row`);
    if (i > 0) assert.ok(b.l >= boxes[i - 1]!.r + 39, `${why}: box ${i} is right of box ${i - 1}, with a gap`);
  });
  const words: Rect[] = out.words.map((c, k) => {
    const { width: w, height: h } = messages[k]!.words;
    return { l: c.x - w / 2, r: c.x + w / 2, t: c.y - h / 2, b: c.y + h / 2 };
  });
  let last = out.height;
  messages.forEach((m, k) => {
    const [arrow, w] = [out.arrows[k]!, words[k]!];
    const [a, b] = [out.boxes[m.from]!.x, out.boxes[m.to]!.x];
    const name = `${why}: message ${k} ${m.from}→${m.to} ${JSON.stringify(arrow)}`;
    if (m.from !== m.to) {
      assert.deepEqual(arrow.map((p) => p.x), [a, b], `${name} runs from lifeline to lifeline`);
      assert.equal(arrow[0]!.y, arrow[1]!.y, `${name} is level`);
      const y = arrow[0]!.y;
      assert.ok(w.b <= y - 6 && w.t >= last + 20, `${name}: its words sit above it, below the message before`);
      const [p, q] = m.from < m.to ? [a, out.boxes[m.from + 1]!.x] : [out.boxes[m.from - 1]!.x, a];
      assert.ok(w.l >= p + 9 && w.r <= q - 9, `${name}: its words fit in the gap it leaves its sender through, so no lifeline crosses them`);
      last = y;
    } else {
      const [top, end] = [arrow[0]!.y, arrow[3]!.y];
      assert.deepEqual(arrow, [{ x: a, y: top }, { x: a + 30, y: top }, { x: a + 30, y: end }, { x: a, y: end }], `${name} loops out right and back`);
      assert.ok(end > top && Math.min(top, w.t) >= last + 20, `${name}: below the message before`);
      assert.equal(w.l, a + 36, `${name}: its words are 6px right of the loop, nearer it than any lifeline`);
      const next = out.boxes[m.from + 1];
      if (next) assert.ok(w.r <= next.x - 9, `${name}: its words end before the next lifeline`);
      last = Math.max(end, w.b);
    }
  });
  assert.ok(out.bottom > last, `${why}: the lifelines run past the last message`);
  words.forEach((w, k) => {
    boxes.forEach((b, i) => assert.ok(!overlaps(w, b), `${why}: message ${k}'s words cover box ${i}`));
    words.forEach((v, j) => assert.ok(j <= k || !overlaps(w, v), `${why}: messages ${k} and ${j}'s words overlap`));
  });
  const numbers = JSON.stringify([out.boxes, out.arrows, out.bottom, out.height]).match(/-?\d+(\.\d+)?/g)!;
  assert.ok(numbers.every((n) => Number.isInteger(Number(n))), `${why}: whole pixels`);
}

test("messages run down in order, each from its lifeline to the other, its words above it", () => {
  const people = [box(), box(140), box(), box(160, 70)];
  const messages = [say(0, 1), say(1, 2), say(2, 3), say(3, 2), say(2, 2), say(2, 1), say(1, 0)];
  const out = layoutSequence(people, messages);
  holds(people, messages, out, "checkout");
  assert.equal(out.height, 70, "every box as tall as the tallest");
  const ys = out.arrows.map((a) => a[0]!.y);
  assert.ok(ys.every((y, k) => k === 0 || y > ys[k - 1]!), `in order: ${ys}`);
});

test("long words widen only the gap their message leaves its sender through, so no lifeline runs through them", () => {
  const people = [box(), box(), box(), box()];
  const plain = layoutSequence(people, []).boxes.map((c) => c.x);
  assert.deepEqual(plain, [60, 220, 380, 540], "boxes 40 apart");
  const one = layoutSequence(people, [say(0, 1, 400)]).boxes.map((c) => c.x);
  assert.deepEqual(one, [60, 480, 640, 800], "the first gap fits 400 and its padding; the rest stay");
  const across = layoutSequence(people, [say(0, 3, 780), say(3, 0, 300)]);
  assert.deepEqual(across.boxes.map((c) => c.x), [60, 860, 1020, 1340], "800 in the first gap, 320 in the last");
  assert.deepEqual(across.words.map((c) => c.x), [460, 1180], "each message's words in the middle of its sender's gap");
});

test("a message to yourself loops out to the right, its words beside it, before the next lifeline", () => {
  const people = [box(), box()];
  const messages = [say(0, 0, 200)];
  const out = layoutSequence(people, messages);
  holds(people, messages, out, "loop");
  assert.equal(out.boxes[1]!.x - out.boxes[0]!.x, 30 + 6 + 200 + 10, "the gap grew for the loop, its words beside it, and room before the next lifeline");
  const last = layoutSequence([box()], [say(0, 0, 300)]);
  holds([box()], [say(0, 0, 300)], last, "loop on the last lifeline");
});

test("any sequence lays out by the rules", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rand = random(seed);
    const people = Array.from({ length: 1 + Math.floor(rand() * 8) }, () => box(120 + 2 * Math.floor(rand() * 70), rand() < 0.2 ? 70 : 50));
    const messages = Array.from({ length: Math.floor(rand() * 40) }, () => {
      const from = Math.floor(rand() * people.length);
      const to = rand() < 0.2 ? from : Math.floor(rand() * people.length);
      return say(from, to, Math.floor(rand() * 300), rand() < 0.1 ? 50 : 25);
    });
    holds(people, messages, layoutSequence(people, messages), `seed ${seed}`);
  }
});
