import { test } from "node:test";
import assert from "node:assert/strict";
import { follow, followersOf } from "../../draw/follow.ts";
import { graphOf } from "../../draw/graph.ts";
import type { Shape } from "../../draw/Game";
import { arrow, boxOf, image, line, rect, sequence, text } from "./board.ts";

const near = (v: number) => Math.round(v * 1000) / 1000;
/** Each shape as its points, or a text as its corner, to the thousandth. */
const where = (shapes: Shape[]) =>
  shapes.map((s) => (s.type === "text" ? [s.id, near(s.x), near(s.y)] : [s.id, ...("points" in s ? s.points.map((p) => [near(p.x), near(p.y)]) : [])]));
const moved = (board: Shape[], moving: string[], after: Shape[]) => where(follow(followersOf(board, new Set(moving), boxOf), after, boxOf));

const p = rect("p", 0, 0, 100, 60);
const q = rect("q", 300, 200, 100, 60);
// down out of p, across, down into q, as the AI routes it, 6px clear of each
const z = arrow("z", [50, 66], [50, 130], [350, 130], [350, 194]);
const yes = text("yes", 190, 100, "Yes");

test("one end follows its box and the other stays: a level arrow turns at right angles, halfway; a slanted one stays straight", () => {
  const board = [p, rect("q", 300, 0, 100, 60), arrow("a", [106, 30], [294, 30])];
  assert.deepEqual(moved(board, ["q"], [rect("q", 300, 100, 100, 60)]), [["a", [106, 30], [200, 30], [200, 130], [294, 130]]]);
  // corner to corner, 6px clear of each
  const slanted = [p, q, arrow("d", [106, 66], [294, 194])];
  assert.deepEqual(moved(slanted, ["q"], [rect("q", 400, 200, 100, 60)]), [["d", [106, 66], [394, 194]]]);
});

test("an image brings the arrows on it: moved, the end keeps its spot; resized, it keeps its place on the edge", () => {
  const board = [image("pic", 0, 0, 100, 60), rect("q", 300, 0, 100, 60), arrow("a", [106, 30], [294, 30])];
  assert.deepEqual(moved(board, ["pic"], [image("pic", 0, 100, 100, 60)]), [["a", [106, 130], [200, 130], [200, 30], [294, 30]]]);
  assert.deepEqual(moved(board, ["pic"], [image("pic", 0, 0, 200, 60)]), [["a", [206, 30], [294, 30]]]);
});

test("both boxes moved alike: the arrow moves whole, bends and words too", () => {
  assert.deepEqual(moved([p, q, z, yes], ["p", "q"], [rect("p", 40, 25, 100, 60), rect("q", 340, 225, 100, 60)]), [
    ["z", [90, 91], [90, 155], [390, 155], [390, 219]],
    ["yes", 230, 125],
  ]);
});

test("a bent arrow becomes an elbow leaving and arriving as it did; its words keep their side, distance and place along its longest run", () => {
  assert.deepEqual(moved([p, q, z, yes], ["q"], [rect("q", 400, 200, 100, 60)]), [
    ["z", [50, 66], [50, 130], [450, 130], [450, 194]],
    // 52% along a run 400 long now, 5px above it as before
    ["yes", 242.167, 100],
  ]);
  // its middle run's old level is no longer between its ends: halfway, then
  assert.deepEqual(moved([p, q, z], ["q"], [rect("q", 300, 100, 100, 60)]), [["z", [50, 66], [50, 80], [350, 80], [350, 94]]]);
  // across, then down, still
  const l = arrow("l", [106, 30], [350, 30], [350, 194]);
  assert.deepEqual(moved([p, q, l], ["q"], [rect("q", 400, 200, 100, 60)]), [["l", [106, 30], [450, 30], [450, 194]]]);
  // straight down, once the two line up
  assert.deepEqual(moved([p, q, z], ["q"], [rect("q", 0, 200, 100, 60)]), [["z", [50, 66], [50, 194]]]);
});

test("a resized box keeps each end at the same spot on it, the same distance away; an arrow's end on nothing stays, a line hanging from it comes along whole, words too", () => {
  const board = [p, arrow("a", [50, 66], [50, 200])];
  assert.deepEqual(moved(board, ["p"], [rect("p", 0, 0, 200, 120)]), [["a", [100, 126], [100, 163], [50, 163], [50, 200]]]);
  const hanging = [p, line("l", [50, 66], [50, 200]), text("out", 56, 120, "Out")];
  assert.deepEqual(moved(hanging, ["p"], [rect("p", 0, 0, 200, 120)]), [["l", [100, 126], [100, 260]], ["out", 106, 180]]);
});

// b moved 40 right: its lifeline whole, each message's end on it with it, the loop whole, words beside
const b40 = [
  ["m1", [50, 90], [290, 90]],
  ["w1", 142.5, 59],
  ["m2", [290, 140], [450, 140]],
  ["w2", 337, 109],
  ["m3", [450, 190], [290, 190]],
  ["w3", 359, 159],
  ["loop", [290, 220], [320, 220], [320, 246], [290, 246]],
  ["w4", 326, 220.5],
];

test("a sequence participant carries its lifeline, and the messages on it follow", () => {
  assert.deepEqual(moved(sequence(), ["b"], [rect("b", 240, 0, 100, 40)]), [["lb", [290, 40], [290, 280]], ...b40]);
  // selected with its box, or dragged alone, the lifeline still takes the messages on it
  assert.deepEqual(moved(sequence(), ["b", "lb"], [rect("b", 240, 0, 100, 40), line("lb", [290, 40], [290, 280])]), b40);
  assert.deepEqual(moved(sequence(), ["lb"], [line("lb", [290, 40], [290, 280])]), b40);
});

test("moved down too, a participant's messages stay level in their rows: their ends slide along its lifeline", () => {
  assert.deepEqual(moved(sequence(), ["b"], [rect("b", 240, 30, 100, 40)]), [["lb", [290, 70], [290, 310]], ...b40]);
  // moved past its first message, that one's end stops at the top of the lifeline
  const m1 = moved(sequence(), ["b"], [rect("b", 240, 70, 100, 40)]).find((s) => s[0] === "m1");
  assert.deepEqual(m1, ["m1", [50, 90], [170, 90], [170, 110], [290, 110]]);
});

test("a line from a box to another line isn't carried: its end on that line stays", () => {
  const board = [rect("kid", 0, 100, 100, 40), line("bus", [-100, 50], [300, 50]), line("drop", [50, 50], [50, 100])];
  assert.deepEqual(moved(board, ["kid"], [rect("kid", 100, 100, 100, 40)]), [["drop", [50, 50], [50, 75], [150, 75], [150, 100]]]);
});

test("a tree's straight line to a child below turns where its neighbours do once the parent moves; so does one drawn 3px off upright", () => {
  const board = [
    rect("coo", 1807, 329, 120, 50),
    rect("ops", 1802, 449, 130, 50),
    line("l", [1867, 379], [1867, 449]),
    line("hand", [1864, 379], [1867, 449]),
  ];
  assert.deepEqual(moved(board, ["coo"], [rect("coo", 1907, 329, 120, 50)]), [
    ["l", [1967, 379], [1967, 414], [1867, 414], [1867, 449]],
    ["hand", [1964, 379], [1964, 414], [1867, 414], [1867, 449]],
  ]);
});

test("a tree's parent moves: the lines to its children keep sharing their first stretch", () => {
  const board = [
    rect("ceo", 1770, 189, 120, 70),
    rect("cto", 1577, 329, 120, 50),
    rect("coo", 1807, 329, 120, 50),
    line("l1", [1830, 259], [1830, 294], [1637, 294], [1637, 329]),
    line("l2", [1830, 259], [1830, 294], [1867, 294], [1867, 329]),
  ];
  assert.deepEqual(moved(board, ["ceo"], [rect("ceo", 1800, 189, 120, 70)]), [
    ["l1", [1860, 259], [1860, 294], [1637, 294], [1637, 329]],
    ["l2", [1860, 259], [1860, 294], [1867, 294], [1867, 329]],
  ]);
});

test("nothing follows a box it isn't on, an arrow or words moving themselves stay with the drag", () => {
  const board = [p, q, z, yes, rect("far", 0, 900, 50, 50)];
  assert.deepEqual(followersOf(board, new Set(["q", "z"]), boxOf), [], "the arrow is being dragged too");
  assert.deepEqual(followersOf(board, new Set(["far"]), boxOf), []);
  assert.deepEqual(followersOf(board, new Set(["z", "yes"]), boxOf), [], "no box moves");
  assert.deepEqual(followersOf(board, new Set(["q", "yes"]), boxOf)[0]!.words, [], "the words are being dragged");
});

test("until its box is moved an end stays put, so a drag back to the start puts everything back", () => {
  const followers = followersOf([p, q, z, yes], new Set(["q"]), boxOf);
  const back = [["z", [50, 66], [50, 130], [350, 130], [350, 194]], ["yes", 190, 100]];
  assert.deepEqual(where(follow(followers, [], boxOf)), back);
  assert.deepEqual(where(follow(followers, [q], boxOf)), back);
});

test("words beside an upright arrow stay beside it as it turns: above its long level run, or by its upright half when that's longer; never on it", () => {
  const top = rect("top", 0, 0, 100, 60);
  const down = arrow("down", [50, 66], [50, 134]);
  // 6px right of the arrow, level with its middle
  const label = text("yes", 56, 87.5, "Yes");
  const board = (x: number) => [top, rect("bottom", x, 140, 100, 60), down, label];
  const after = (x: number) => follow(followersOf(board(0), new Set(["bottom"]), boxOf), [rect("bottom", x, 140, 100, 60)], boxOf);
  assert.deepEqual(where(after(200)), [["down", [50, 66], [50, 100], [250, 100], [250, 134]], ["yes", 133.5, 69]], "6px above the middle of the level run");
  assert.deepEqual(where(after(30)), [["down", [50, 66], [50, 100], [80, 100], [80, 134]], ["yes", 56, 70.5]], "6px right of the middle of the run leaving the top box");
  for (let x = -300; x <= 300; x += 10) {
    if (!x) continue;
    const moved = after(x);
    const [path, words] = [moved[0]!, moved[1]!] as [Extract<Shape, { type: "arrow" }>, Extract<Shape, { type: "text" }>];
    const b = boxOf(words);
    const runs = path.points.slice(1).map((q, i) => [path.points[i]!, q] as const);
    const through = runs.some(([a, c]) =>
      Math.max(a.x, c.x) > b.left && Math.min(a.x, c.x) < b.right && Math.max(a.y, c.y) > b.top && Math.min(a.y, c.y) < b.bottom);
    assert.ok(!through, `moved ${x}: the arrow runs through its words`);
    const read = graphOf([top, rect("bottom", x, 140, 100, 60), ...moved], boxOf);
    assert.deepEqual(read.edges.map((e) => e.words.map((t) => t.text)), [["Yes"]], `moved ${x}: the words are still read as the arrow's`);
  }
});
