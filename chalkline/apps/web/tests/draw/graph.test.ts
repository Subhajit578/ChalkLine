import { test } from "node:test";
import assert from "node:assert/strict";
import { graphOf, nodeAt, type Graph } from "../../draw/graph.ts";
import type { Shape } from "../../draw/Game";
import type { Labelled } from "../../draw/labels";
import { arrow, boxOf, circle, line, rect, sequence, text } from "./board.ts";

const read = (g: Graph) => ({
  nodes: g.nodes.map((n) => [n.shape.id, n.name]),
  edges: g.edges.map((e) => [e.shape.id, e.from, e.to, e.label]),
  loose: g.loose.map((e) => [e.shape.id, e.from, e.to, e.label]),
});

test("the AI's login flowchart reads back as its steps, its arrows and their Yes and No", () => {
  // as the board stored it: arrows stop 6px short of each outline, the loop back leaves the decision's slanted side
  const board = [
    circle("start", 1160, -1, 44, "Start"),
    rect("password", 1028, 123, 264, 70, { kind: "parallelogram", label: "Enter password" }),
    rect("valid", 1070, 298, 180, 100, { kind: "rhombus", label: "Valid?" }),
    rect("in", 1080, 503, 160, 70, { label: "Signed in" }),
    circle("end", 1160, 693, 40, "End"),
    arrow("a1", [1160, 49], [1160, 117]),
    arrow("a2", [1160, 199], [1160, 292]),
    arrow("a3", [1160, 404], [1160, 497]),
    text("yes", 1171, 439, "Yes"),
    arrow("a4", [1108, 321], [1108, 199]),
    text("no", 1118, 234, "No"),
    arrow("a5", [1160, 579], [1160, 647]),
  ];
  assert.deepEqual(read(graphOf(board, boxOf)), {
    nodes: [["start", "Start"], ["password", "Enter password"], ["valid", "Valid?"], ["in", "Signed in"], ["end", "End"]],
    edges: [
      ["a1", "start", "password", ""],
      ["a2", "password", "valid", ""],
      ["a3", "valid", "in", "Yes"],
      ["a4", "valid", "password", "No"],
      ["a5", "in", "end", ""],
    ],
    loose: [],
  });
});

test("the AI's org chart reads back: lines meet the outlines and share their first stretch", () => {
  const board = [
    rect("ceo", 1770, 189, 120, 70, { label: "Ada Park\nCEO" }),
    rect("cto", 1577, 329, 120, 50, { label: "CTO" }),
    rect("coo", 1807, 329, 120, 50, { label: "COO" }),
    rect("web", 1502, 449, 120, 50, { label: "Web team" }),
    line("l1", [1830, 259], [1830, 294], [1637, 294], [1637, 329]),
    line("l2", [1830, 259], [1830, 294], [1867, 294], [1867, 329]),
    line("l3", [1637, 379], [1637, 414], [1562, 414], [1562, 449]),
  ];
  const g = graphOf(board, boxOf);
  assert.deepEqual(read(g).edges, [["l1", "ceo", "cto", ""], ["l2", "ceo", "coo", ""], ["l3", "cto", "web", ""]]);
  assert.equal(g.nodes[0]!.name, "Ada Park\nCEO");
});

test("an end inside a box, or stopped a little short of it, is on it; further out, or pointing at nothing, it's loose", () => {
  const board = [
    rect("p", 0, 0, 100, 60),
    rect("q", 300, 0, 100, 60),
    arrow("inside", [50, 30], [290, 30]),
    arrow("short", [50, 30], [286, 30]),
    arrow("nowhere", [50, 100], [50, 300]),
  ];
  assert.deepEqual(read(graphOf(board, boxOf)), {
    nodes: [["p", ""], ["q", ""]],
    edges: [["inside", "p", "q", ""]],
    loose: [["short", "p", null, ""], ["nowhere", null, null, ""]],
  });
});

test("an end belongs to the box inside a group, not the group; the group is named by its title", () => {
  const board = [
    rect("group", 0, 0, 400, 300),
    text("title", 20, 10, "Checkout"),
    rect("cart", 40, 80, 120, 60, { label: "Cart" }),
    rect("pay", 240, 80, 120, 60, { label: "Pay" }),
    rect("done", 500, 80, 120, 60, { label: "Done" }),
    arrow("in", [166, 110], [234, 110]),
    arrow("out", [366, 110], [494, 110]),
  ];
  assert.deepEqual(read(graphOf(board, boxOf)), {
    nodes: [["group", "Checkout"], ["cart", "Cart"], ["pay", "Pay"], ["done", "Done"]],
    edges: [["in", "cart", "pay", ""], ["out", "pay", "done", ""]],
    loose: [],
  });
});

test("words written inside a box without a label name it, top line first; free words name nothing", () => {
  const board = [
    rect("box", 0, 0, 200, 100),
    text("role", 20, 50, "CEO"),
    text("name", 20, 10, "Ada Park"),
    rect("labelled", 300, 0, 200, 100, { label: "Its own words" }),
    text("ignored", 320, 40, "Not its name"),
    text("free", 0, 400, "A note to self"),
  ];
  assert.deepEqual(read(graphOf(board, boxOf)).nodes, [["box", "Ada Park\nCEO"], ["labelled", "Its own words"]]);
});

test("an end is on a shape's real outline: a diamond's corners and a circle's are outside it", () => {
  const diamond = rect("d", 0, 0, 100, 100, { kind: "rhombus" }) as Labelled;
  assert.equal(nodeAt({ x: 5, y: 5 }, [diamond], boxOf), null, "28px from the slanted side, though inside the box");
  assert.equal(nodeAt({ x: 22, y: 20 }, [diamond], boxOf), diamond, "just outside the slanted side");
  const ring = circle("c", 0, 0, 50) as Labelled;
  assert.equal(nodeAt({ x: 0, y: 60 }, [ring], boxOf), ring);
  assert.equal(nodeAt({ x: 45, y: 45 }, [ring], boxOf), null, "inside the bounding square, but 13.6px from the circle");
});

test("of two boxes near an end, the nearer; of two it's inside, the one on top", () => {
  const left = rect("left", 0, 0, 100, 100) as Labelled;
  const right = rect("right", 110, 0, 100, 100) as Labelled;
  assert.equal(nodeAt({ x: 103, y: 50 }, [left, right], boxOf), left);
  assert.equal(nodeAt({ x: 108, y: 50 }, [left, right], boxOf), right);
  const under = rect("under", 0, 0, 100, 100) as Labelled;
  const over = rect("over", 50, 50, 100, 100) as Labelled;
  assert.equal(nodeAt({ x: 75, y: 75 }, [under, over], boxOf), over);
});

test("a sequence diagram reads as its participants: lifelines and messages hang from lines, so they're loose", () => {
  const board = [
    rect("a", 0, 0, 120, 50, { label: "Shopper" }),
    rect("b", 160, 0, 120, 50, { label: "API" }),
    { ...(line("la", [60, 50], [60, 200]) as object), dashed: true } as Shape,
    { ...(line("lb", [220, 50], [220, 200]) as object), dashed: true } as Shape,
    arrow("hi", [60, 101], [220, 101]),
    text("words", 118, 70, "Buy"),
  ];
  assert.deepEqual(read(graphOf(board, boxOf)), {
    nodes: [["a", "Shopper"], ["b", "API"]],
    edges: [],
    loose: [["la", "a", null, ""], ["lb", "b", null, ""], ["hi", null, null, "Buy"]],
  });
});

/** A small seeded generator, so a failing board can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("through the grid, every end lands on the node checking every box would find, giant boxes and far-off ones included", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const rand = random(seed);
    const anywhere = () => (rand() - 0.5) * 6000 + (seed % 2 ? 1e6 : -1e6);
    const boxes: Labelled[] = [];
    for (let i = 0; i < 50; i++) {
      const size = (rand() < 0.08 ? 50_000 : 1) * (20 + rand() * 200);
      const kind = rand() < 0.3 ? { kind: "rhombus" } : {};
      boxes.push((rand() < 0.3 ? circle(`c${i}`, anywhere(), anywhere(), size / 2) : rect(`r${i}`, anywhere(), anywhere(), size, size * (0.3 + rand()), kind)) as Labelled);
    }
    // half the ends just inside or outside some box's edge, where SLACK decides
    const end = (): [number, number] => {
      if (rand() < 0.5) return [anywhere(), anywhere()];
      const b = boxOf(boxes[Math.floor(rand() * boxes.length)]!);
      const off = (rand() - 0.5) * 40;
      return rand() < 0.5 ? [b.left + off, b.top + rand() * (b.bottom - b.top)] : [b.left + rand() * (b.right - b.left), b.bottom + off];
    };
    const lines = Array.from({ length: 80 }, (_, i) => arrow(`a${i}`, end(), end()));
    const g = graphOf([...boxes, ...lines], boxOf);
    const found = new Map([...g.edges, ...g.loose].map((e) => [e.shape.id, [e.from, e.to]]));
    for (const l of lines as Extract<Shape, { type: "arrow" }>[]) {
      const expected = [l.points[0]!, l.points[1]!].map((p) => nodeAt(p, boxes, boxOf)?.id ?? null);
      assert.deepEqual(found.get(l.id), expected, `seed ${seed}, ${l.id}`);
    }
  }
});

test("an end on no box can sit on a line instead: a message on the lifelines it runs between, a loop on its own", () => {
  const g = graphOf(sequence(), boxOf);
  const on = Object.fromEntries([...g.edges, ...g.loose].map((e) => [e.shape.id, [e.from ?? e.fromLine, e.to ?? e.toLine]]));
  assert.deepEqual(on, { la: ["a", null], lb: ["b", null], lc: ["c", null], m1: ["la", "lb"], m2: ["lb", "lc"], m3: ["lc", "lb"], loop: ["lb", "lb"] });
  assert.deepEqual(read(g).loose.filter(([, , , label]) => label), [["m1", null, null, "Order"], ["m2", null, null, "Charge"], ["m3", null, null, "OK"], ["loop", null, null, "Save"]]);
});
