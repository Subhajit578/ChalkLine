import { test } from "node:test";
import assert from "node:assert/strict";
import { recognise, type Recognised } from "../../draw/recognise.ts";
import { polygonOf } from "../../draw/routing.ts";
import { seeded } from "./seeded.ts";
import { dense, drawnArrow, drawnLoop, ring, shaky, stepped, type Point } from "./hand.ts";

const TURN = Math.PI * 2;
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** What was read, with the line it logged, so a failure says what was measured. */
function read(stroke: Point[], px = 1): { found: Recognised | null; why: string } {
  let why = "(too small to look at)";
  const found = recognise(stroke, px, (line) => (why = line));
  return { found, why };
}

/** A box somewhere on the board: 60 to 400 across, at most 2.5 times as long as it is wide. */
function someBox(r: () => number) {
  const w = 60 + r() * 340;
  const h = Math.min(400, Math.max(60, w * (0.4 + r() * 2.1)));
  return { left: -2000 + r() * 4000, top: -2000 + r() * 4000, w, h };
}

/** Whether a box that was read is the true one, give or take 6% of its longer side. */
function sameBox(found: Recognised | null, kind: "rhombus" | "triangle" | undefined, box: ReturnType<typeof someBox>, why: string) {
  assert.ok(found && found.type === "rect", why);
  assert.equal(found.kind, kind, why);
  const slack = Math.max(box.w, box.h) * 0.06;
  for (const [got, want] of [[found.x, box.left], [found.y, box.top], [found.x + found.width, box.left + box.w], [found.y + found.height, box.top + box.h]] as const) {
    assert.ok(Math.abs(got - want) <= slack, `${why}: edge at ${got.toFixed(1)}, drawn at ${want.toFixed(1)}`);
  }
}

test("a hand-drawn circle becomes that circle", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const r = seeded(seed);
    const [cx, cy, radius] = [-2000 + r() * 4000, -2000 + r() * 4000, 30 + r() * 170];
    const { found, why } = read(drawnLoop(ring(cx, cy, radius), r, radius * 2, { round: 0 }));
    const at = `seed ${seed}, ${why}`;
    assert.ok(found && found.type === "circle", at);
    assert.ok(apart({ x: found.centerX, y: found.centerY }, { x: cx, y: cy }) <= radius * 0.12, at);
    assert.ok(Math.abs(found.radius - radius) <= radius * 0.12, at);
  }
});

for (const kind of [undefined, "rhombus", "triangle"] as const) {
  test(`a hand-drawn ${kind ?? "rectangle"} becomes that ${kind ?? "rectangle"}`, () => {
    for (let seed = 1; seed <= 100; seed++) {
      const r = seeded(seed);
      const box = someBox(r);
      const corners =
        polygonOf(kind, box.left, box.top, box.w, box.h) ??
        [{ x: box.left, y: box.top }, { x: box.left + box.w, y: box.top }, { x: box.left + box.w, y: box.top + box.h }, { x: box.left, y: box.top + box.h }];
      const { found, why } = read(drawnLoop(corners, r, Math.min(box.w, box.h)));
      sameBox(found, kind, box, `seed ${seed}, ${why}`);
    }
  });
}

test("a hand-drawn line becomes that line", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const r = seeded(seed);
    const [length, angle] = [60 + r() * 440, r() * TURN];
    const from = { x: -2000 + r() * 4000, y: -2000 + r() * 4000 };
    const to = { x: from.x + length * Math.cos(angle), y: from.y + length * Math.sin(angle) };
    const { found, why } = read(shaky([from, to], r, length));
    const at = `seed ${seed}, ${why}`;
    assert.ok(found && found.type === "line", at);
    // 6% of its length, and the 4px a nearly level line may move to be level
    for (const [got, want] of [[found.points[0], from], [found.points[1], to]] as const) assert.ok(apart(got, want) <= length * 0.06 + 4, at);
  }
});

test("a hand-drawn arrow becomes that arrow, pointing the way it was drawn", () => {
  for (let seed = 1; seed <= 100; seed++) {
    const r = seeded(seed);
    const [length, angle] = [80 + r() * 420, r() * TURN];
    const from = { x: -2000 + r() * 4000, y: -2000 + r() * 4000 };
    const tip = { x: from.x + length * Math.cos(angle), y: from.y + length * Math.sin(angle) };
    const barb = Math.max(14 / length, 0.12 + r() * 0.23);
    const stroke = drawnArrow(from, tip, r, { barbs: r() < 0.5 ? 1 : 2, barb, spread: (20 + r() * 20) * (Math.PI / 180) });
    const { found, why } = read(stroke);
    const at = `seed ${seed}, ${why}`;
    assert.ok(found && found.type === "arrow", at);
    assert.ok(apart(found.points[0], from) <= length * 0.06 + 4, at);
    assert.ok(apart(found.points[1], tip) <= length * 0.06 + 4, at);
  }
});

test("arrows in eight directions, with one barb and with two", () => {
  for (let step = 0; step < 8; step++) {
    for (const barbs of [1, 2]) {
      const angle = (step / 8) * TURN;
      const tip = { x: 200 * Math.cos(angle), y: 200 * Math.sin(angle) };
      const { found, why } = read(drawnArrow({ x: 0, y: 0 }, tip, seeded(step + 1), { barbs, wobble: 0.01 }));
      assert.ok(found && found.type === "arrow", `direction ${step}, ${barbs} barb(s), ${why}`);
      assert.ok(apart(found.points[1], tip) <= 8, `direction ${step}, ${barbs} barb(s): tip at ${JSON.stringify(found.points[1])}`);
    }
  }
});

test("a line with a hook too long to be a head stays a stroke", () => {
  const hooked = (barb: number) => read(drawnArrow({ x: 0, y: 0 }, { x: 300, y: 0 }, seeded(1), { barb, wobble: 0 })).found;
  assert.equal(hooked(0.6), null);
  assert.equal(hooked(0.3)?.type, "arrow");
  // and one too short to be a head is the hand letting go: still a line
  assert.equal(hooked(0.02)?.type, "line");
});

test("a line drawn nearly level or upright comes back exactly so", () => {
  const level = read(dense([{ x: 100, y: 100 }, { x: 300, y: 105 }])).found;
  assert.deepEqual(level, { type: "line", points: [{ x: 100, y: 102.5 }, { x: 300, y: 102.5 }] });
  const upright = read(dense([{ x: 50, y: 0 }, { x: 44, y: 240 }])).found;
  assert.deepEqual(upright, { type: "line", points: [{ x: 47, y: 0 }, { x: 47, y: 240 }] });
  // 12px off level is a slant someone meant
  const slanted = read(dense([{ x: 100, y: 100 }, { x: 300, y: 112 }])).found;
  assert.deepEqual(slanted, { type: "line", points: [{ x: 100, y: 100 }, { x: 300, y: 112 }] });
});

/** A closed path through these corners, as [x, y] pairs. */
const closed = (corners: number[][]): Point[] => dense([...corners, corners[0]!].map(([x, y]) => ({ x: x!, y: y! })));
const tilted = (degrees: number): Point[] => {
  const tilt = (degrees * Math.PI) / 180;
  return closed([[-150, -75], [150, -75], [150, 75], [-150, 75]].map(([x, y]) => [x! * Math.cos(tilt) - y! * Math.sin(tilt), x! * Math.sin(tilt) + y! * Math.cos(tilt)]));
};

test("small slips are forgiven", () => {
  // not quite level
  assert.equal(read(tilted(3)).found?.type, "rect");
  // stopping short of where it began
  const gap = read(dense([{ x: 30, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }, { x: 0, y: 0 }, { x: 8, y: 0 }])).found;
  assert.deepEqual(gap, { type: "rect", x: 0, y: 0, width: 300, height: 150 });
  // running on past it
  const past = read(dense([{ x: 30, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 150 }, { x: 0, y: 150 }, { x: 0, y: 0 }, { x: 80, y: 3 }])).found;
  assert.ok(past?.type === "rect" && past.width === 300, JSON.stringify(past));
});

test("a stroke drawn a pixel at a time reads as the same shape", () => {
  // a slow mouse reports whole pixels, one axis at a time: a staircase up to 41% longer than the line it follows
  assert.equal(read(stepped([{ x: 0, y: 0 }, { x: 200, y: 170 }])).found?.type, "line");
  assert.equal(read(stepped(drawnArrow({ x: 0, y: 0 }, { x: 200, y: 170 }, seeded(2), { barbs: 2, wobble: 0 }))).found?.type, "arrow");
  const diamond = polygonOf("rhombus", 0, 0, 200, 140)!;
  const found = read(stepped([...diamond, diamond[0]!])).found;
  assert.ok(found?.type === "rect" && found.kind === "rhombus", JSON.stringify(found));
});

/** Curves no shape should be read into. */
const NEVER: Record<string, Point[]> = {
  spiral: Array.from({ length: 200 }, (_, i) => {
    const turn = (i / 200) * TURN * 2.5;
    return { x: (10 + turn * 12) * Math.cos(turn), y: (10 + turn * 12) * Math.sin(turn) };
  }),
  zigzag: dense([0, 1, 2, 3, 4, 5, 6].map((i) => ({ x: i * 50, y: i % 2 ? 80 : 0 }))),
  "the letter S": Array.from({ length: 120 }, (_, i) => {
    const t = i / 119;
    return { x: 60 * Math.sin(t * TURN), y: t * 200 };
  }),
  "the letter C": Array.from({ length: 100 }, (_, i) => {
    const turn = Math.PI / 4 + (i / 99) * Math.PI * 1.5;
    return { x: 100 * Math.cos(turn), y: 100 * Math.sin(turn) };
  }),
  "a figure of eight": Array.from({ length: 160 }, (_, i) => {
    const turn = (i / 159) * TURN;
    return { x: 80 * Math.sin(turn), y: 60 * Math.sin(turn * 2) };
  }),
  "an oval twice as wide as tall": dense([...ring(0, 0, 160, 80), { x: 160, y: 0 }]),
  "a rectangle tilted 20 degrees": tilted(20),
  "a rectangle tilted 8 degrees": tilted(8),
  // the board has a parallelogram of its own, which a rectangle would be the wrong guess for
  "a parallelogram": closed([[50, 0], [250, 0], [200, 120], [0, 120]]),
  "a trapezium": closed([[50, 0], [200, 0], [250, 120], [0, 120]]),
  "a triangle pointing down": closed([[0, 0], [200, 0], [100, 170]]),
  "a triangle leaning to one side": closed([[60, 0], [200, 170], [0, 170]]),
  "a triangle with a square corner": closed([[0, 0], [200, 170], [0, 170]]),
  "a five-pointed star": dense(
    Array.from({ length: 11 }, (_, i) => {
      const [turn, reach] = [(i / 10) * TURN - Math.PI / 2, i % 2 ? 45 : 110];
      return { x: reach * Math.cos(turn), y: reach * Math.sin(turn) };
    }),
  ),
  "a hairpin": dense([{ x: 0, y: 0 }, { x: 0, y: 300 }, { x: 40, y: 300 }, { x: 40, y: 0 }]),
  "a line there and back": dense([{ x: 0, y: 0 }, { x: 300, y: 4 }, { x: 2, y: 2 }]),
  "a tick": dense([{ x: 0, y: 60 }, { x: 40, y: 100 }, { x: 140, y: 0 }]),
  "a dot": [{ x: 10, y: 10 }, { x: 12, y: 11 }, { x: 11, y: 13 }],
};

test("what isn't clearly a shape stays a stroke", () => {
  for (const [name, stroke] of Object.entries(NEVER)) {
    const { found, why } = read(stroke);
    assert.equal(found, null, `${name} was read as ${JSON.stringify(found)} (${why})`);
  }
  for (let seed = 1; seed <= 30; seed++) {
    const r = seeded(seed);
    // a scribble: a walk that keeps changing its mind
    let [at, heading] = [{ x: 0, y: 0 }, r() * TURN];
    const scribble = Array.from({ length: 150 }, () => {
      heading += (r() - 0.5) * 2.4;
      at = { x: at.x + 9 * Math.cos(heading), y: at.y + 9 * Math.sin(heading) };
      return at;
    });
    const { found, why } = read(scribble);
    assert.equal(found, null, `scribble ${seed} was read as ${JSON.stringify(found)} (${why})`);
  }
});

/** Between a circle (power 2) and a square (a high power): |x|^n + |y|^n = 1. */
const squircle = (power: number): Point[] =>
  Array.from({ length: 201 }, (_, i) => {
    const turn = (i / 200) * TURN;
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    return { x: 100 * Math.sign(c) * Math.abs(c) ** (2 / power), y: 100 * Math.sign(s) * Math.abs(s) ** (2 / power) };
  });

test("a shape halfway between a circle and a square stays a stroke", () => {
  assert.equal(read(squircle(2)).found?.type, "circle");
  assert.equal(read(squircle(16)).found?.type, "rect");
  const { found, why } = read(squircle(4));
  assert.equal(found, null, why);
});

test("the same hand movement reads the same at any zoom", () => {
  const stroke = drawnLoop(ring(0, 0, 14), seeded(7), 28, { round: 0 });
  // 28 across at 100% is 28 screen pixels: looked at. Zoomed out to a third it is 9: a dot.
  assert.equal(read(stroke, 1).found?.type, "circle");
  assert.equal(read(stroke, 3).found, null);
  // an arrowhead 6 board units long is 24 screen pixels at 400%
  const arrow = drawnArrow({ x: 0, y: 0 }, { x: 60, y: 0 }, seeded(3), { barb: 0.1, wobble: 0 });
  assert.equal(read(arrow, 0.25).found?.type, "arrow");
  assert.equal(read(arrow, 1).found?.type, "line");
});

test("degenerate strokes are left alone", () => {
  assert.equal(recognise([], 1), null);
  assert.equal(recognise([{ x: 5, y: 5 }], 1), null);
  assert.equal(recognise(Array.from({ length: 40 }, () => ({ x: 5, y: 5 })), 1), null);
});

test("a 10,000-point stroke is read in under 20ms", () => {
  const long = (path: Point[]) => dense(path, lengthOf(path) / 10_000);
  const lengthOf = (path: Point[]) => path.slice(1).reduce((sum, p, i) => sum + apart(path[i]!, p), 0);
  const strokes = [long([...ring(0, 0, 300), { x: 300, y: 0 }]), long(drawnArrow({ x: 0, y: 0 }, { x: 900, y: 300 }, seeded(1), { barbs: 2 }))];
  for (const stroke of strokes) {
    assert.ok(stroke.length >= 10_000, `${stroke.length} points`);
    // the first run pays for compiling; the quickest of five is the cost
    let best = Infinity;
    for (let run = 0; run < 5; run++) {
      const from = performance.now();
      assert.ok(recognise(stroke, 1));
      best = Math.min(best, performance.now() - from);
    }
    assert.ok(best < 20, `took ${best.toFixed(1)}ms`);
  }
});
