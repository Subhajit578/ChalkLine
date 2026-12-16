import { test } from "node:test";
import assert from "node:assert/strict";
import { simplifyStroke, nearestEdge, straightPoints, polygonOf } from "../../draw/routing.ts";
import { isDrawable } from "../../draw/shapeGuard.ts";
import { rankPeople } from "../../draw/people.ts";
import { ANNOTATE_TAKEN, clearOfToolbar, clearSpot, dockSpot, freeArea, sidePanelSpot, takenNear } from "../../draw/placement.ts";
import { popLive } from "../../draw/generations.ts";
import type { Shape } from "../../draw/Game";
import { isIdentity, MIN_GAP, tidy, type Box, type Resize, type TidyOp } from "../../draw/tidy.ts";

test("simplifyStroke drops points on a straight run and keeps the ends", () => {
  const line = Array.from({ length: 200 }, (_, i) => ({ x: i, y: i * 2 }));
  assert.deepEqual(simplifyStroke(line, 0.5), [line[0], line[199]]);
});

test("straightPoints snaps to the axis the drag mostly went along", () => {
  const from = { x: 10, y: 10 };
  assert.deepEqual(straightPoints(from, { x: 60, y: 25 }), [from, { x: 60, y: 10 }]);
  assert.deepEqual(straightPoints(from, { x: 0, y: -40 }), [from, { x: 10, y: -40 }]);
});

test("polygonOf keeps every kind inside its box and leaves curved ones to the renderer", () => {
  for (const kind of ["triangle", "rhombus", "parallelogram"] as const) {
    const corners = polygonOf(kind, 10, 20, 100, 60)!;
    assert.ok(corners.every((p) => p.x >= 10 && p.x <= 110 && p.y >= 20 && p.y <= 80), kind);
  }
  assert.equal(polygonOf("cylinder", 0, 0, 10, 10), null);
  assert.equal(polygonOf(undefined, 0, 0, 10, 10), null);
});

test("simplifyStroke keeps corners", () => {
  const corner = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 10, y: 10 }];
  assert.deepEqual(simplifyStroke(corner, 0.5), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
});

test("simplifyStroke never strays further than the tolerance", () => {
  // a noisy arc, the kind a hand actually draws
  const arc = Array.from({ length: 2000 }, (_, i) => {
    const t = i / 2000;
    return { x: 300 * Math.cos(t * 5) + Math.sin(i * 12.9898) * 0.3, y: 300 * Math.sin(t * 5) + Math.cos(i * 78.233) * 0.3 };
  });
  const tolerance = 0.5;
  const simple = simplifyStroke(arc, tolerance);
  assert.ok(simple.length < arc.length / 2, `expected far fewer points, kept ${simple.length}`);

  const toSegment = (p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
    const dx = b.x - a.x, dy = b.y - a.y, l = dx * dx + dy * dy;
    const u = l === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l));
    return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
  };
  for (const p of arc) {
    let nearest = Infinity;
    for (let i = 1; i < simple.length; i++) nearest = Math.min(nearest, toSegment(p, simple[i - 1]!, simple[i]!));
    assert.ok(nearest <= tolerance + 1e-9, `a point ended up ${nearest} from the simplified stroke`);
  }
});

test("simplifyStroke leaves short strokes and a zero tolerance alone", () => {
  const two = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
  assert.equal(simplifyStroke(two, 1), two);
  const three = [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }];
  assert.equal(simplifyStroke(three, 0), three);
});

test("isDrawable accepts every shape type and refuses what would break a repaint", () => {
  const hash = "a".repeat(64);
  const good = [
    { id: "1", type: "rect", x: 0, y: 0, width: -5, height: 5, color: "ink" },
    { id: "2", type: "circle", centerX: 0, centerY: 0, radius: 5 },
    { id: "3", type: "pencil", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    { id: "4", type: "line", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
    { id: "5", type: "arrow", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] },
    { id: "6", type: "text", x: 0, y: 0, text: "hi", fontSize: 20, fontFamily: "sans-serif" },
    { id: "7", type: "image", x: 0, y: 0, width: 5, height: 5, hash },
  ];
  for (const shape of good) assert.ok(isDrawable(shape), shape.type);

  const bad = [
    null,
    "rect",
    { type: "rect", x: 0, y: 0, width: 5, height: 5 },                      // no id
    { id: "1", type: "pencil", points: null },
    { id: "1", type: "pencil", points: [{ x: 0, y: 0 }] },
    { id: "1", type: "line", points: [{ x: 0, y: 0 }, { x: "1", y: 1 }] },
    { id: "1", type: "rect", x: NaN, y: 0, width: 5, height: 5 },
    { id: "1", type: "circle", centerX: 0, centerY: 0 },
    { id: "1", type: "text", x: 0, y: 0, text: 5, fontSize: 20, fontFamily: "x" },
    { id: "1", type: "image", x: 0, y: 0, width: 5, height: 5, hash: "../evil" },
    { id: "1", type: "hexagon" },
  ];
  for (const shape of bad) assert.equal(isDrawable(shape), false, JSON.stringify(shape));
});

test("nearestEdge docks a dropped toolbar to the closest side, never the middle", () => {
  assert.equal(nearestEdge(500, 10, 1000, 800), "top");
  assert.equal(nearestEdge(500, 790, 1000, 800), "bottom");
  assert.equal(nearestEdge(15, 400, 1000, 800), "left");
  assert.equal(nearestEdge(990, 400, 1000, 800), "right");
  // dead centre still resolves to an edge
  assert.ok(["top", "bottom", "left", "right"].includes(nearestEdge(500, 400, 1000, 800)));
});

test("rankPeople puts the most shapes first and keeps online people who have not drawn", () => {
  const person = (id: string, shapes: number) => ({ id, username: id, avatar: "", shapes });
  const people = [person("cat", 2), person("ann", 0), person("bob", 5), person("dan", 0), person("eve", 2)];
  const ranked = rankPeople(people, new Set(["dan", "eve"]));
  // eve beats cat on the tie by being online; ann is neither drawing nor online
  assert.deepEqual(ranked.map((p) => p.id), ["bob", "eve", "cat", "dan"]);
});

test("clearOfToolbar moves the top-right corner out from under the toolbar only when it covers it", () => {
  const panel = { width: 100, height: 40 };
  const rect = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height });

  assert.deepEqual(clearOfToolbar(rect(10, 10, 780, 44), panel, 800, 10), { top: 62 });
  assert.deepEqual(clearOfToolbar(rect(746, 10, 44, 580), panel, 800, 10), { right: 62 });
  assert.deepEqual(clearOfToolbar(rect(10, 10, 300, 44), panel, 800, 10), {});
  assert.deepEqual(clearOfToolbar(rect(10, 546, 780, 44), panel, 800, 10), {});
});

test("undo takes back the newest generation still on the board", () => {
  const stack = [
    { id: "g1", shapeIds: ["a", "b"] },
    { id: "g2", shapeIds: ["c"] },
    { id: "g3", shapeIds: ["d", "e"] },
  ];
  // g3 was erased by hand, and b of g1 is gone too
  const live = new Set(["a", "c"]);
  const first = popLive(stack, (id) => live.has(id));
  assert.deepEqual(first.ids, ["c"]);
  assert.deepEqual(first.stack.map((g) => g.id), ["g1"]);
  assert.equal(first.id, "g2", "named, so the panel can tell it is still its own drawing");
  assert.deepEqual(popLive(first.stack, (id) => live.has(id)).ids, ["a"]);
  assert.deepEqual(popLive([], () => true), { stack: [], id: null, ids: [], restore: [], removed: [] });
  assert.equal(stack.length, 3, "the input stack is left alone");
});

test("undo puts tidied shapes back, and still deletes what an earlier drawing made", () => {
  const moved = { type: "rect", id: "a", x: 0, y: 0, width: 10, height: 10, color: "ink" } as const;
  const stack = [
    { id: "draw", shapeIds: ["a", "b"] },
    { id: "tidy", before: [moved, { ...moved, id: "gone" }] },
  ];
  const live = new Set(["a", "b"]);
  const first = popLive(stack, (id) => live.has(id));
  assert.deepEqual(first, { stack: [stack[0]], id: "tidy", ids: [], restore: [moved], removed: [] });
  assert.deepEqual(popLive(first.stack, (id) => live.has(id)).ids, ["a", "b"]);
});

test("undo of handwriting typed out deletes its text and gives back the strokes it took off, unless the text is all gone", () => {
  const strokes: Shape[] = [
    { type: "pencil", id: "s1", color: "ink", points: [{ x: 0, y: 0 }, { x: 5, y: 9 }] },
    { type: "pencil", id: "s2", color: "ink", points: [{ x: 8, y: 0 }, { x: 12, y: 9 }] },
  ];
  const stack = [
    { id: "draw", shapeIds: ["a"] },
    { id: "typed", shapeIds: ["t1", "t2"], removed: [...strokes] },
  ];
  // one of its two texts was deleted by hand: the other goes, and every stroke comes back
  const first = popLive(stack, (id) => ["a", "t2"].includes(id));
  assert.deepEqual(first, { stack: [stack[0]], id: "typed", ids: ["t2"], restore: [], removed: [...strokes] });
  // both deleted by hand: the action is dropped like any other with nothing left, and the undo takes back the drawing before it
  assert.deepEqual(popLive(stack, (id) => id === "a"), { stack: [], id: "draw", ids: ["a"], restore: [], removed: [] });
});

const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, right: left + width, bottom: top + height });
const item = (b: Box, resize: Resize = "stretch") => ({ box: b, resize });
const op = (name: string, args: object) => ({ name, args }) as TidyOp;

test("tidy aligns to the selection's own edges and centre lines", () => {
  const items = [item(box(0, 0, 100, 50)), item(box(200, 40, 50, 100))];
  assert.deepEqual(tidy(items, [op("align", { edge: "left" })]).map((c) => c.dx), [0, -200]);
  assert.deepEqual(tidy(items, [op("align", { edge: "right" })]).map((c) => c.dx), [150, 0]);
  assert.deepEqual(tidy(items, [op("align", { edge: "center" })]).map((c) => c.dx), [75, -100]);
  assert.deepEqual(tidy(items, [op("align", { edge: "bottom" })]).map((c) => c.dy), [90, 0]);
  assert.deepEqual(tidy(items, [op("align", { edge: "middle" })]).map((c) => c.dy), [45, -20]);
});

test("tidy distributes shapes of different widths with equal gaps, outermost ones fixed", () => {
  const items = [item(box(0, 0, 100, 10)), item(box(500, 0, 20, 10)), item(box(130, 0, 60, 10))];
  const changes = tidy(items, [op("distribute", { axis: "horizontal" })]);
  // span 520, widths 180: gaps of 170 -> the 60-wide box starts at 270
  assert.deepEqual(changes.map((c) => c.dx), [0, 0, 140]);
  assert.deepEqual(tidy(items.slice(0, 2), [op("distribute", { axis: "horizontal" })]).map((c) => c.dx), [0, 0]);
});

test("tidy never distributes shapes into each other: wider than their span, the row grows from the first, MIN_GAP apart", () => {
  const moved = (items: { box: Box }[], changes: { dx: number; dy: number }[]) =>
    items.map(({ box: b }, i) => ({ left: b.left + changes[i]!.dx, right: b.right + changes[i]!.dx, top: b.top + changes[i]!.dy, bottom: b.bottom + changes[i]!.dy }));
  const overlaps = (boxes: Box[]) => boxes.some((a, i) => boxes.slice(i + 1).some((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
  // "line them up": align top, then distribute along the row
  const row = [item(box(0, 0, 160, 70)), item(box(60, 40, 160, 70)), item(box(120, 100, 160, 70))];
  const lined = tidy(row, [op("align", { edge: "top" }), op("distribute", { axis: "horizontal" })]);
  assert.deepEqual(lined.map((c) => [c.dx, c.dy]), [[0, 0], [160 + MIN_GAP - 60, -40], [2 * (160 + MIN_GAP) - 120, -100]]);
  // "space them evenly" on four scattered boxes: distribute across, then down
  const scattered = [item(box(0, 0, 160, 70)), item(box(40, 30, 160, 70)), item(box(90, 10, 160, 70)), item(box(20, 50, 160, 70))];
  const spread = tidy(scattered, [op("distribute", { axis: "horizontal" }), op("distribute", { axis: "vertical" })]);
  assert.equal(overlaps(moved(scattered, spread)), false);
  assert.ok(isIdentity(spread[0]!));
  // a column spread across has nothing to collide with, so it stays a column
  const column = [item(box(0, 0, 160, 70)), item(box(0, 100, 160, 70)), item(box(0, 200, 160, 70))];
  assert.ok(tidy(column, [op("distribute", { axis: "horizontal" })]).every(isIdentity));
});

test("tidy matches sizes: rects stretch, circles and images keep proportions, text and lines are left alone", () => {
  const items = [item(box(0, 0, 100, 50)), item(box(0, 0, 40, 40), "uniform"), item(box(0, 0, 200, 20)), item(box(0, 0, 5, 300), "none")];
  const changes = tidy(items, [op("match_size", { dimension: "width", to: "largest" })]);
  assert.deepEqual(changes.map((c) => [c.sx, c.sy]), [[2, 1], [5, 5], [1, 1], [1, 1]]);
});

test("tidy applies operations in order", () => {
  const items = [item(box(0, 0, 50, 50)), item(box(300, 100, 100, 100))];
  const changes = tidy(items, [op("match_size", { dimension: "both", to: "largest" }), op("align", { edge: "top" })]);
  assert.deepEqual(changes.map((c) => [c.sx, c.sy, c.dx, c.dy]), [[2, 2, 0, 0], [1, 1, 0, -100]]);
});

test("takenNear: what is around an image, the nearest first, never a frame around it, never a box of no size", () => {
  const image = { left: 0, top: 0, right: 400, bottom: 300 };
  const beside = { left: 460, top: 0, right: 860, bottom: 300 };
  const far = { left: 5000, top: 0, right: 5100, bottom: 100 };
  const frame = { left: -50, top: -50, right: 450, bottom: 350 };
  // a level line has no height, and the server refuses a box without any
  const level = { left: -300, top: 100, right: -100, bottom: 100 };
  assert.deepEqual(takenNear(image, [far, level, frame, beside]), [
    { x: 460, y: 0, width: 400, height: 300 },
    { x: -300, y: 100, width: 200, height: 1 },
  ]);
  const many = Array.from({ length: 300 }, (_, i) => ({ left: 410 + i, top: 0, right: 420 + i, bottom: 10 }));
  const kept = takenNear(image, [...many].reverse());
  assert.equal(kept.length, ANNOTATE_TAKEN);
  assert.equal(kept[0]!.x, 410);
});

test("clearSpot keeps a free centre, steps right past what is there, and past the last thing in its row when nothing near is free", () => {
  const size = { width: 100, height: 100 };
  const centre = { x: 0, y: 0 };
  assert.deepEqual(clearSpot(size, centre, []), centre);
  assert.deepEqual(clearSpot(size, centre, [box(-60, -60, 120, 120)]), { x: 160, y: 0 });
  assert.deepEqual(clearSpot(size, centre, [box(-1000, -1000, 100000, 2000)]), { x: 99080, y: 0 });
  // a busy row, 20px between boxes, and one far right but above it: past the row's end, wherever that is
  const row = [...Array.from({ length: 30 }, (_, i) => box(-60 + 120 * i, -60, 100, 120)), box(50000, -500, 100, 100)];
  assert.deepEqual(clearSpot(size, centre, row), { x: 3600, y: 0 });
});

test("tidy calls a change under half a pixel no change: shapes sit on whole pixels", () => {
  assert.ok(isIdentity({ dx: 1e-13, dy: -0.33, sx: 1 + 1e-12, sy: 1 }));
  assert.equal(isIdentity({ dx: 0.6, dy: 0, sx: 1, sy: 1 }), false);
  assert.equal(isIdentity({ dx: 0, dy: 0, sx: 1.01, sy: 1 }), false);
  // shapes stored on whole pixels and already evenly spaced, the gaps a third of a pixel apart
  const spaced = [box(0, 0, 100, 50), box(170, 0, 100, 50), box(341, 0, 100, 50), box(511, 0, 100, 50)];
  assert.ok(tidy(spaced.map((b) => item(b)), [op("distribute", { axis: "horizontal" })]).every(isIdentity));
});

test("freeArea takes each bar off the side it sits on", () => {
  const view = { width: 1000, height: 800 };
  const topBar = box(300, 12, 400, 44);
  const panel = box(240, 600, 520, 176);
  const leftBar = box(12, 200, 44, 400);
  assert.deepEqual(freeArea(view, []), { left: 0, top: 0, right: 1000, bottom: 800 });
  assert.deepEqual(freeArea(view, [topBar, panel]), { left: 0, top: 56, right: 1000, bottom: 600 });
  assert.deepEqual(freeArea(view, [leftBar, panel]), { left: 56, top: 0, right: 1000, bottom: 600 });
});

test("dockSpot keeps a docked bar on screen, and slides it along its edge past the toolbar", () => {
  const view = { width: 1000, height: 800 };
  const panel = { width: 520, height: 130 };
  const topBar = box(10, 10, 600, 46);
  assert.deepEqual(dockSpot("bottom", 240, panel, view, 10, [topBar]), { offset: 240, inset: 10 }, "nothing in the way");
  assert.deepEqual(dockSpot("bottom", 900, panel, view, 10, []), { offset: 470, inset: 10 }, "kept on screen");
  const leftBar = box(10, 10, 46, 700);
  assert.deepEqual(dockSpot("bottom", 10, panel, view, 10, [leftBar]), { offset: 64, inset: 10 }, "just past a toolbar down the side");
});

test("sidePanelSpot runs the panel down its side, clear of the toolbar and the top-right corner", () => {
  const view = { width: 1000, height: 800 };
  const toolbar = box(10, 10, 600, 46);
  const corner = box(840, 10, 150, 36);
  assert.deepEqual(sidePanelSpot("right", 380, view, 10, [toolbar, corner]), { inset: 10, top: 54, bottom: 10 }, "under the corner, the toolbar ends before it");
  assert.deepEqual(sidePanelSpot("left", 380, view, 10, [toolbar, corner]), { inset: 10, top: 64, bottom: 10 }, "under the toolbar");
  assert.deepEqual(sidePanelSpot("left", 380, view, 10, [box(10, 10, 46, 700)]), { inset: 64, top: 10, bottom: 10 }, "beside a toolbar down the same side");
  assert.deepEqual(sidePanelSpot("left", 380, view, 10, [box(300, 744, 400, 46)]), { inset: 10, top: 10, bottom: 64 }, "above a toolbar along the bottom");
});

test("dockSpot sits a bar just inside the toolbar when its edge has no room, or stays put when nothing would be clear", () => {
  const view = { width: 1000, height: 800 };
  const panel = { width: 520, height: 130 };
  // the toolbar fills the bottom: the panel sits 8 above it
  assert.deepEqual(dockSpot("bottom", 240, panel, view, 10, [box(10, 744, 900, 46)]), { offset: 240, inset: 64 });
  // a side panel beside a toolbar down the same side
  assert.deepEqual(dockSpot("left", 300, { width: 340, height: 130 }, view, 10, [box(10, 10, 46, 700)]), { offset: 300, inset: 64 });
  // across the top, below both the toolbar and the top-right corner
  const corner = box(840, 10, 150, 36);
  assert.deepEqual(dockSpot("top", 470, panel, view, 10, [box(10, 10, 600, 46), corner]), { offset: 470, inset: 64 });
  // a window too narrow to clear a toolbar down the side: the panel stays on its edge
  assert.deepEqual(dockSpot("bottom", 40, panel, { width: 560, height: 300 }, 10, [box(10, 10, 46, 280)]), { offset: 30, inset: 10 });
});
