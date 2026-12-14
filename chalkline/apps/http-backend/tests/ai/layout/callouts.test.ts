import { test } from "node:test";
import assert from "node:assert/strict";
import { CALLOUT_GAP, crosses, layoutCallouts } from "../../../src/ai/layout/callouts";
import type { Point } from "../../../src/ai/layout/flow";
import type { Frame } from "../../../src/ai/layout/notes";

// graph.ts: an end within this of a box's outline is on it
const SLACK = 12;

type Rect = { l: number; r: number; t: number; b: number };
const rect = (f: Frame): Rect => ({ l: f.x, r: f.x + f.width, t: f.y, b: f.y + f.height });
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const near = (p: Point, r: Rect, by: number) => p.x >= r.l - by && p.x <= r.r + by && p.y >= r.t - by && p.y <= r.b + by;

/** A small seeded generator, so a failing image can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("on 150 random images: labels clear of the image and of each other, each arrow from its label to its part, none crossing", () => {
  for (let seed = 1; seed <= 150; seed++) {
    const next = random(seed);
    const image = { x: next() * 2000 - 1000, y: next() * 2000 - 1000, width: 80 + next() * 1500, height: 80 + next() * 1500 };
    const parts = Array.from({ length: 1 + Math.floor(next() * 8) }, () => {
      const w = 0.01 + next() * 0.6;
      const h = 0.01 + next() * 0.6;
      const [l, t] = [next() * (1 - w), next() * (1 - h)];
      return { x: image.x + l * image.width, y: image.y + t * image.height, width: w * image.width, height: h * image.height };
    });
    const label = { width: 180, height: 2 * (23 + Math.floor(next() * 40)) };
    const out = layoutCallouts(image, parts, label);
    const why = `seed ${seed}`;
    const img = rect(image);
    const labels = out.labels.map((p) => ({ l: p.x, r: p.x + label.width, t: p.y, b: p.y + label.height }));
    assert.equal(labels.length, parts.length, why);
    assert.ok(labels.filter((l) => l.r < img.l).length <= 5 && labels.filter((l) => l.l > img.r).length <= 5, `${why}: more than five labels a side`);
    labels.forEach((a, i) => {
      assert.ok(a.r <= img.l - CALLOUT_GAP + 1e-6 || a.l >= img.r + CALLOUT_GAP - 1e-6, `${why}: label ${i} isn't clear of the image`);
      labels.forEach((b, j) => assert.ok(i >= j || !overlaps(a, b), `${why}: labels ${j} and ${i} overlap`));
    });
    out.arrows.forEach(([from, to], i) => {
      const own = labels[i]!;
      const onEdge = Math.abs(from.x - own.l) < 1e-6 || Math.abs(from.x - own.r) < 1e-6;
      assert.ok(onEdge && near(from, own, 1e-6), `${why}: arrow ${i} doesn't start on its label`);
      assert.ok(!near(from, img, SLACK), `${why}: arrow ${i} starts close enough to the image to be read as starting there`);
      assert.ok(near(to, img, SLACK), `${why}: arrow ${i} doesn't end on the image`);
      assert.ok(near(to, rect(parts[i]!), 4 + 1e-6), `${why}: arrow ${i} doesn't end at its part`);
    });
    for (let a = 0; a < out.arrows.length; a++) {
      for (let b = a + 1; b < out.arrows.length; b++) assert.ok(!crosses(out.arrows[a]!, out.arrows[b]!), `${why}: arrows ${a} and ${b} cross`);
    }
  }
});

test("a part goes on the side its middle is on, its label level with it when nothing is in the way", () => {
  const image = { x: 0, y: 0, width: 400, height: 300 };
  const out = layoutCallouts(image, [{ x: 20, y: 100, width: 60, height: 40 }, { x: 300, y: 200, width: 80, height: 60 }], { width: 180, height: 50 });
  assert.deepEqual(out.labels, [{ x: -228, y: 95 }, { x: 448, y: 205 }]);
  assert.deepEqual(out.arrows[0], [{ x: -48, y: 120 }, { x: 16, y: 120 }]);
});

test("something beside the image sends every label to the other side, and something each side sends them above and below", () => {
  const image = { x: 0, y: 0, width: 480, height: 480 };
  const label = { width: 180, height: 46 };
  const parts = [{ x: 30, y: 40, width: 60, height: 40 }, { x: 40, y: 380, width: 80, height: 50 }, { x: 380, y: 60, width: 70, height: 40 }, { x: 360, y: 400, width: 90, height: 40 }];
  // a picture pasted next to another sits 60 away, and a column of labels needs 228
  const [left, right] = [{ x: -540, y: 0, width: 480, height: 480 }, { x: 540, y: 0, width: 480, height: 480 }];
  const boxes = (taken: Frame[]) => layoutCallouts(image, parts, label, taken).labels.map((p) => ({ l: p.x, r: p.x + label.width, t: p.y, b: p.y + label.height }));

  assert.ok(boxes([right]).every((b) => b.r <= -CALLOUT_GAP), "the right is taken, so every label goes left");
  assert.ok(boxes([left]).every((b) => b.l >= 480 + CALLOUT_GAP), "the left is taken, so every label goes right");
  const rows = boxes([left, right]);
  assert.ok(rows.every((b) => b.b <= -CALLOUT_GAP || b.t >= 480 + CALLOUT_GAP), "both sides are taken, so the labels go above and below");
  assert.ok(rows.every((b) => !overlaps(b, rect(left)) && !overlaps(b, rect(right))));
  assert.equal(rows.filter((b) => b.b <= -CALLOUT_GAP).length, 2);
  // nowhere is clear: the two columns, as with nothing in the way
  const everywhere = [{ x: -3000, y: -3000, width: 6480, height: 6480 }];
  assert.deepEqual(layoutCallouts(image, parts, label, everywhere), layoutCallouts(image, parts, label));
});

test("on 150 random images with things around them: the rules hold wherever the labels go, and they never cover more than the two columns would", () => {
  for (let seed = 1; seed <= 150; seed++) {
    const next = random(seed);
    const image = { x: next() * 2000 - 1000, y: next() * 2000 - 1000, width: 80 + next() * 900, height: 80 + next() * 900 };
    const parts = Array.from({ length: 1 + Math.floor(next() * 8) }, () => {
      const w = 0.01 + next() * 0.6;
      const h = 0.01 + next() * 0.6;
      const [l, t] = [next() * (1 - w), next() * (1 - h)];
      return { x: image.x + l * image.width, y: image.y + t * image.height, width: w * image.width, height: h * image.height };
    });
    const label = { width: 180, height: 2 * (23 + Math.floor(next() * 40)) };
    // one to four things, each off one side of the image
    const taken = Array.from({ length: 1 + Math.floor(next() * 4) }, () => {
      const [w, h, gap, side] = [40 + next() * 600, 40 + next() * 600, 20 + next() * 200, Math.floor(next() * 4)];
      const along = (from: number, length: number, own: number) => from - own + next() * (length + own);
      if (side < 2) return { x: side === 0 ? image.x - gap - w : image.x + image.width + gap, y: along(image.y, image.height, h), width: w, height: h };
      return { x: along(image.x, image.width, w), y: side === 2 ? image.y - gap - h : image.y + image.height + gap, width: w, height: h };
    });
    const out = layoutCallouts(image, parts, label, taken);
    const why = `seed ${seed}`;
    const img = rect(image);
    const boxOf = (p: Point): Rect => ({ l: p.x, r: p.x + label.width, t: p.y, b: p.y + label.height });
    const labels = out.labels.map(boxOf);
    // the gap a label keeps from anything else on the board, as callouts.ts has it
    const covers = (all: Point[]) => all.map(boxOf).filter((b) => taken.some((t) => overlaps({ l: b.l - 12, r: b.r + 12, t: b.t - 12, b: b.b + 12 }, rect(t)))).length;
    assert.equal(labels.length, parts.length, why);
    assert.ok(covers(out.labels) <= covers(layoutCallouts(image, parts, label).labels), `${why}: covers more than the two columns`);
    labels.forEach((a, i) => {
      const clear = a.r <= img.l - CALLOUT_GAP + 1e-6 || a.l >= img.r + CALLOUT_GAP - 1e-6 || a.b <= img.t - CALLOUT_GAP + 1e-6 || a.t >= img.b + CALLOUT_GAP - 1e-6;
      assert.ok(clear, `${why}: label ${i} isn't clear of the image`);
      labels.forEach((b, j) => assert.ok(i >= j || !overlaps(a, b), `${why}: labels ${j} and ${i} overlap`));
    });
    out.arrows.forEach(([from, to], i) => {
      const own = labels[i]!;
      const onEdge = [own.l, own.r].some((x) => Math.abs(from.x - x) < 1e-6) || [own.t, own.b].some((y) => Math.abs(from.y - y) < 1e-6);
      assert.ok(onEdge && near(from, own, 1e-6), `${why}: arrow ${i} doesn't start on its label`);
      assert.ok(!near(from, img, SLACK), `${why}: arrow ${i} starts close enough to the image to be read as starting there`);
      assert.ok(near(to, img, SLACK), `${why}: arrow ${i} doesn't end on the image`);
      assert.ok(near(to, rect(parts[i]!), 4 + 1e-6), `${why}: arrow ${i} doesn't end at its part`);
    });
    for (let a = 0; a < out.arrows.length; a++) {
      for (let b = a + 1; b < out.arrows.length; b++) assert.ok(!crosses(out.arrows[a]!, out.arrows[b]!), `${why}: arrows ${a} and ${b} cross`);
    }
  }
});

test("crossing: two segments through each other cross; touching ends or running side by side don't", () => {
  const s = (a: number, b: number, c: number, d: number): [Point, Point] => [{ x: a, y: b }, { x: c, y: d }];
  assert.equal(crosses(s(0, 0, 10, 10), s(0, 10, 10, 0)), true);
  assert.equal(crosses(s(0, 0, 10, 10), s(10, 10, 20, 0)), false);
  assert.equal(crosses(s(0, 0, 10, 0), s(0, 5, 10, 5)), false);
});
