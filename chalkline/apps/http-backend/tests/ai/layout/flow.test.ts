import { test } from "node:test";
import assert from "node:assert/strict";
import { layoutFlow, type FlowEdge, type FlowLayout, type FlowNode, type Point } from "../../../src/ai/layout/flow";

type Rect = { l: number; r: number; t: number; b: number };
const node = (id: string, width = 160, height = 70): FlowNode => ({ id, width, height });
const edge = (from: string, to: string, words?: number): FlowEdge => ({ from, to, ...(words && { label: { width: words, height: 25 } }) });
const vertical = (p: Point, q: Point) => p.x === q.x;

/** Whether a straight run from p to q passes through the inside of r (a pixel in from its edge). */
const crosses = (p: Point, q: Point, r: Rect) =>
  Math.min(p.x, q.x) < r.r - 1 && Math.max(p.x, q.x) > r.l + 1 && Math.min(p.y, q.y) < r.b - 1 && Math.max(p.y, q.y) > r.t + 1;
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/** What every flowchart layout must hold, whatever the graph. */
function holds(nodes: FlowNode[], edges: FlowEdge[], out: FlowLayout, why: string) {
  const rect = (id: string): Rect => {
    const c = out.centres.get(id)!;
    const n = nodes.find((m) => m.id === id)!;
    return { l: c.x - n.width / 2, r: c.x + n.width / 2, t: c.y - n.height / 2, b: c.y + n.height / 2 };
  };
  const rects = new Map(nodes.map((n) => [n.id, rect(n.id)]));
  for (const a of nodes) for (const b of nodes) if (a !== b) assert.ok(!overlaps(rects.get(a.id)!, rects.get(b.id)!), `${why}: ${a.id} and ${b.id} overlap`);

  out.routes.forEach((route, i) => {
    const { from, to } = edges[i]!;
    const name = `${why}: ${from}→${to} ${JSON.stringify(route)}`;
    const within = (p: Point, r: Rect) => r.l < p.x && p.x < r.r && r.t < p.y && p.y < r.b;
    assert.ok(within(route[0]!, rect(from)) && within(route.at(-1)!, rect(to)), `${name} starts in its source and ends in its target`);
    for (let k = 0; k + 1 < route.length; k++) {
      const [p, q] = [route[k]!, route[k + 1]!];
      assert.ok(p.x === q.x || p.y === q.y, `${name} turns only at right angles`);
      for (const [id, r] of rects) {
        const own = (id === from && k === 0) || (id === to && k === route.length - 2);
        assert.ok(own || !crosses(p, q, r), `${name} runs through ${id}`);
      }
    }
    // room for the arrowhead: the last run, outside the target and the source
    const [p, q] = [route.at(-2)!, route.at(-1)!];
    const [s, t] = [rects.get(from)!, rects.get(to)!];
    const start = route.length === 2 ? (vertical(p, q) ? (p.y < q.y ? s.b : s.t) : p.x < q.x ? s.r : s.l) : vertical(p, q) ? p.y : p.x;
    const run = vertical(p, q) ? (p.y < q.y ? t.t - start : start - t.b) : p.x < q.x ? t.l - start : start - t.r;
    assert.ok(run >= 20, `${name} has ${run}px before its arrowhead`);
  });

  const words = out.labels.map((c, i) => {
    const size = edges[i]!.label;
    assert.equal(c === null, size === undefined, `${why}: only an edge with words has words placed`);
    return c && size ? { l: c.x - size.width / 2, r: c.x + size.width / 2, t: c.y - size.height / 2, b: c.y + size.height / 2 } : null;
  });
  words.forEach((w, i) => {
    if (!w) return;
    for (const [id, r] of rects) assert.ok(!overlaps(w, r), `${why}: the words of edge ${i} cover ${id}`);
    words.forEach((v, j) => assert.ok(!v || i === j || !overlaps(w, v), `${why}: the words of edges ${i} and ${j} overlap`));
    out.routes.forEach((route, j) => {
      for (let k = 0; k + 1 < route.length; k++) assert.ok(!crosses(route[k]!, route[k + 1]!, w), `${why}: edge ${j} runs through the words of edge ${i}`);
    });
  });

  // two arrows never run along the same line, or side by side closer than a loop's port keeps from other lines
  // (PORT_CLEARANCE, the least room the layout leaves), unless they leave one node or arrive at one
  out.routes.forEach((a, i) =>
    out.routes.forEach((b, j) => {
      if (j <= i || edges[i]!.from === edges[j]!.from || edges[i]!.to === edges[j]!.to) return;
      for (let k = 0; k + 1 < a.length; k++) {
        for (let m = 0; m + 1 < b.length; m++) {
          const [p, q, u, v] = [a[k]!, a[k + 1]!, b[m]!, b[m + 1]!];
          if (vertical(p, q) !== vertical(u, v)) continue;
          const [apart, along] = vertical(p, q)
            ? [Math.abs(p.x - u.x), Math.min(Math.max(p.y, q.y), Math.max(u.y, v.y)) - Math.max(Math.min(p.y, q.y), Math.min(u.y, v.y))]
            : [Math.abs(p.y - u.y), Math.min(Math.max(p.x, q.x), Math.max(u.x, v.x)) - Math.max(Math.min(p.x, q.x), Math.min(u.x, v.x))];
          assert.ok(along <= 0 || apart >= 8, `${why}: ${edges[i]!.from}→${edges[i]!.to} and ${edges[j]!.from}→${edges[j]!.to} run ${apart}px apart for ${along}px`);
        }
      }
    })
  );
}

/** A small seeded generator, so a failing graph can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A flowchart-like graph: a tree of steps, then merges, skips and loops back, some arrows with words. */
function randomFlow(rand: () => number): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const sizes = [[160, 70], [180, 100], [80, 80], [180, 70], [140, 90], [240, 70]] as const;
  const count = 2 + Math.floor(rand() * 14);
  const nodes = Array.from({ length: count }, (_, i) => {
    const [w, h] = sizes[Math.floor(rand() * sizes.length)]!;
    return node(`n${i}`, w, h);
  });
  const edges: FlowEdge[] = [];
  const seen = new Set<string>();
  const add = (a: number, b: number) => {
    if (a === b || seen.has(`${a}>${b}`)) return;
    seen.add(`${a}>${b}`);
    edges.push(edge(`n${a}`, `n${b}`, rand() < 0.3 ? 20 + 2 * Math.floor(rand() * 40) : undefined));
  };
  for (let i = 1; i < count; i++) add(Math.floor(rand() * i), i);
  for (let k = Math.floor(rand() * count); k > 0; k--) add(Math.floor(rand() * count), Math.floor(rand() * count));
  return { nodes, edges };
}

test("a chain runs straight down, or straight across when the flow runs right", () => {
  const nodes = [node("a"), node("b"), node("c")];
  const edges = [edge("a", "b"), edge("b", "c")];
  for (const direction of ["down", "right"] as const) {
    const out = layoutFlow(nodes, edges, direction);
    holds(nodes, edges, out, direction);
    for (const route of out.routes) {
      assert.equal(route.length, 2, JSON.stringify(route));
      assert.equal(vertical(route[0]!, route[1]!), direction === "down");
    }
  }
});

test("a loop back leaves its source's top and enters its target's bottom, off the middle the other arrows use", () => {
  const nodes = [node("ask"), node("check", 180, 100), node("done")];
  const edges = [edge("ask", "check"), edge("check", "done", 30), edge("check", "ask", 24)];
  const out = layoutFlow(nodes, edges, "down");
  holds(nodes, edges, out, "loop");
  const [ask, check] = [out.centres.get("ask")!, out.centres.get("check")!];
  const loop = out.routes[2]!;
  assert.ok(ask.y < check.y, "the loop is the arrow that runs back up");
  assert.ok(vertical(loop[0]!, loop[1]!) && loop[1]!.y < loop[0]!.y && loop[0]!.x !== check.x, `it leaves upward, off-centre: ${JSON.stringify(loop)}`);
  assert.ok(vertical(loop.at(-2)!, loop.at(-1)!) && loop.at(-1)!.x !== ask.x, "it arrives from below, off-centre");
});

test("any flowchart lays out without overlaps, in either direction", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { nodes, edges } = randomFlow(random(seed));
    for (const direction of ["down", "right"] as const) holds(nodes, edges, layoutFlow(nodes, edges, direction), `seed ${seed} ${direction}`);
  }
});

test("any id works, even ones a plain object would choke on", () => {
  const ids = ["__proto__", "constructor", "toString", "a\x01b", "", "n0"];
  const nodes = ids.map((id) => node(id));
  const edges = ids.slice(1).map((id, i) => edge(ids[i]!, id, i % 2 ? 20 : undefined)).concat(edge("n0", "__proto__"));
  const out = layoutFlow(nodes, edges, "down");
  holds(nodes, edges, out, "odd ids");
  assert.deepEqual([...out.centres.keys()], ids);
});
