import { test } from "node:test";
import assert from "node:assert/strict";
import type { FlowNode, Point } from "../../../src/ai/layout/flow";
import { layoutTree, treeOf, type TreeLayout } from "../../../src/ai/layout/tree";

type Rect = { l: number; r: number; t: number; b: number };
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
/** Whether a straight run from p to q passes through the inside of r (a pixel in from its edge). */
const crosses = (p: Point, q: Point, r: Rect) =>
  Math.min(p.x, q.x) < r.r - 1 && Math.max(p.x, q.x) > r.l + 1 && Math.min(p.y, q.y) < r.b - 1 && Math.max(p.y, q.y) > r.t + 1;
const vertical = (p: Point, q: Point) => p.x === q.x;

/** A small seeded generator, so a failing tree can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether every node's parents lead to the root, and `order` is breadth first: a permutation, each parent before its children. */
function isTree(parent: (number | null)[], order: number[]): boolean {
  const roots = parent.filter((p) => p === null).length;
  const seen = new Map(order.map((i, k) => [i, k]));
  return roots === 1 && seen.size === parent.length && order.length === parent.length && parent.every((p, i) => p === null || seen.get(p)! < seen.get(i)!);
}

test("the first node without a parent is the root; any other without one, or naming an unknown id or itself, hangs from it", () => {
  const { order, parent } = treeOf([
    { id: "a", parent: "c" },
    { id: "top" },
    { id: "c", parent: "top" },
    { id: "second root" },
    { id: "lost", parent: "ghost" },
    { id: "self", parent: "self" },
  ]);
  assert.deepEqual(parent, [2, null, 1, 1, 1, 1]);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 0], "breadth first, children in the order given");
});

test("a cycle is cut once, where the walk up closes it; a tree with no parentless node is rooted at its first", () => {
  // a → b → c → a, with d hanging from c; and x → y → x off to one side
  const cyclic = treeOf([
    { id: "top" },
    { id: "a", parent: "b" },
    { id: "b", parent: "c" },
    { id: "c", parent: "a" },
    { id: "d", parent: "c" },
    { id: "x", parent: "y" },
    { id: "y", parent: "x" },
  ]);
  assert.deepEqual(cyclic.parent, [null, 0, 3, 1, 3, 0, 5], "a's link and x's are the ones cut; b, c, d and y keep theirs");
  assert.ok(isTree(cyclic.parent, cyclic.order));
  const rootless = treeOf([{ id: "a", parent: "b" }, { id: "b", parent: "a" }]);
  assert.deepEqual(rootless.parent, [null, 0]);
});

test("whatever parents are named, the result is one tree, and every link that already led to the root is kept", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const rand = random(seed);
    const count = 1 + Math.floor(rand() * 30);
    const ids = Array.from({ length: count }, (_, i) => `n${i}`);
    const nodes = ids.map((id) => {
      const roll = rand();
      const parent = roll < 0.1 ? undefined : roll < 0.15 ? "ghost" : ids[Math.floor(rand() * count)];
      return parent === undefined ? { id } : { id, parent };
    });
    const { order, parent } = treeOf(nodes);
    assert.ok(isTree(parent, order), `seed ${seed}: ${JSON.stringify(parent)}`);
    const root = parent.indexOf(null);
    nodes.forEach((n, i) => {
      // following the named parents from i reaches the root without going round
      const walk = new Set<number>();
      let at: number | undefined = i;
      while (at !== undefined && at !== root && !walk.has(at)) {
        walk.add(at);
        const p: string | undefined = nodes[at]!.parent;
        at = p === undefined ? undefined : ids.indexOf(p) < 0 ? undefined : ids.indexOf(p);
      }
      if (at === root && i !== root) assert.equal(parent[i], ids.indexOf(n.parent!), `seed ${seed}: ${n.id} keeps its parent`);
    });
  }
});

/** What every tree layout must hold. */
function holds(nodes: FlowNode[], parent: (number | null)[], out: TreeLayout, why: string) {
  const rect = (i: number): Rect => {
    const c = out.centres.get(nodes[i]!.id)!;
    return { l: c.x - nodes[i]!.width / 2, r: c.x + nodes[i]!.width / 2, t: c.y - nodes[i]!.height / 2, b: c.y + nodes[i]!.height / 2 };
  };
  const rects = nodes.map((_, i) => rect(i));
  rects.forEach((a, i) => rects.forEach((b, j) => assert.ok(i === j || !overlaps(a, b), `${why}: ${i} and ${j} overlap`)));
  const within = (p: Point, r: Rect) => r.l < p.x && p.x < r.r && r.t < p.y && p.y < r.b;
  out.routes.forEach((route, i) => {
    const p = parent[i] ?? null;
    assert.equal(route === null, p === null, `${why}: only the root has no line`);
    if (!route || p === null) return;
    const name = `${why}: ${p}→${i} ${JSON.stringify(route)}`;
    assert.ok(within(route[0]!, rects[p]!) && within(route.at(-1)!, rects[i]!), `${name} starts in its parent and ends in its child`);
    for (let k = 0; k + 1 < route.length; k++) {
      const [a, b] = [route[k]!, route[k + 1]!];
      assert.ok(a.x === b.x || a.y === b.y, `${name} turns only at right angles`);
      rects.forEach((r, j) => {
        const own = (j === p && k === 0) || (j === i && k === route.length - 2);
        assert.ok(own || !crosses(a, b, r), `${name} runs through ${j}`);
      });
    }
  });
  // lines share a stretch only when they leave the same parent
  out.routes.forEach((a, i) =>
    out.routes.forEach((b, j) => {
      if (!a || !b || j <= i || parent[i] === parent[j]) return;
      for (let k = 0; k + 1 < a.length; k++) {
        for (let m = 0; m + 1 < b.length; m++) {
          const [p, q, u, v] = [a[k]!, a[k + 1]!, b[m]!, b[m + 1]!];
          const along = vertical(p, q) && vertical(u, v) && p.x === u.x
            ? Math.min(Math.max(p.y, q.y), Math.max(u.y, v.y)) - Math.max(Math.min(p.y, q.y), Math.min(u.y, v.y))
            : !vertical(p, q) && !vertical(u, v) && p.y === u.y
              ? Math.min(Math.max(p.x, q.x), Math.max(u.x, v.x)) - Math.max(Math.min(p.x, q.x), Math.min(u.x, v.x))
              : 0;
          assert.ok(along <= 0, `${why}: the lines into ${i} and ${j} share ${along}px`);
        }
      }
    })
  );
  const numbers = JSON.stringify([...out.centres.values(), ...out.routes]).match(/-?\d+(\.\d+)?/g) ?? [];
  assert.ok(numbers.every((n) => Number.isInteger(Number(n))), `${why}: whole pixels`);
  assert.ok(!JSON.stringify([...out.centres.values()].map((c) => Object.is(c.x, -0) || Object.is(c.y, -0))).includes("true"), `${why}: no -0`);
}

/** A random tree, breadth first as layoutTree takes it, with box sizes like drawTools makes. */
function randomTree(rand: () => number, topic: boolean): { nodes: FlowNode[]; parent: (number | null)[] } {
  const count = 1 + Math.floor(rand() * 40);
  const raw = Array.from({ length: count }, (_, i) => (i === 0 ? { id: "n0" } : { id: `n${i}`, parent: `n${Math.floor(rand() * i)}` }));
  const { order, parent } = treeOf(raw);
  const at = new Map(order.map((i, k) => [i, k]));
  const widths = [120, 130, 152, 174, 240];
  const nodes = order.map((i, k) => {
    if (topic && k === 0) return { id: raw[i]!.id, width: 202, height: 202 };
    return { id: raw[i]!.id, width: widths[Math.floor(rand() * widths.length)]!, height: rand() < 0.2 ? 70 : 50 };
  });
  return { nodes, parent: order.map((i) => (parent[i] === null ? null : at.get(parent[i]!)!)) };
}

test("an org chart runs down: children below their parent in the order given, each parent centred over them", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { nodes, parent } = randomTree(random(seed), false);
    const out = layoutTree(nodes, parent, "org");
    holds(nodes, parent, out, `seed ${seed} org`);
    const c = (i: number) => out.centres.get(nodes[i]!.id)!;
    nodes.forEach((_, i) => {
      const kids = parent.flatMap((p, k) => (p === i ? [k] : []));
      if (!kids.length) return;
      assert.ok(kids.every((k) => c(k).y > c(i).y), `seed ${seed}: ${i}'s children are below it`);
      assert.ok(kids.every((k, n) => n === 0 || c(k).x > c(kids[n - 1]!).x), `seed ${seed}: ${i}'s children run left to right in order`);
      assert.ok(Math.abs(c(i).x - (c(kids[0]!).x + c(kids.at(-1)!).x) / 2) <= 0.5, `seed ${seed}: ${i} is centred over its children`);
    });
  }
});

test("a mind map has its topic in the middle and each branch on one side, as even as can be, read clockwise", () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { nodes, parent } = randomTree(random(seed), true);
    const out = layoutTree(nodes, parent, "mind");
    holds(nodes, parent, out, `seed ${seed} mind`);
    const c = (i: number) => out.centres.get(nodes[i]!.id)!;
    assert.deepEqual(c(0), { x: 0, y: 0 });
    const branchOf = (i: number): number => (parent[i] === 0 ? i : branchOf(parent[i]!));
    const branches = parent.flatMap((p, k) => (p === 0 ? [k] : []));
    const side = new Map(branches.map((b) => [b, Math.sign(c(b).x)]));
    nodes.forEach((_, i) => {
      if (i === 0) return;
      assert.equal(Math.sign(c(i).x), side.get(branchOf(i)), `seed ${seed}: ${i} is on its branch's side`);
      if (parent[i] !== 0) assert.ok(Math.abs(c(i).x) > Math.abs(c(parent[i]!).x), `seed ${seed}: ${i} is further out than its parent`);
    });
    // the first branches go right, top to bottom; the rest go left, bottom to top
    const right = branches.filter((b) => side.get(b) === 1);
    const left = branches.filter((b) => side.get(b) === -1);
    assert.deepEqual([...right, ...left], branches, `seed ${seed}: the right side has the first branches`);
    assert.ok(right.every((b, n) => n === 0 || c(b).y > c(right[n - 1]!).y), `seed ${seed}: right side top to bottom`);
    assert.ok(left.every((b, n) => n === 0 || c(b).y < c(left[n - 1]!).y), `seed ${seed}: left side bottom to top`);
    // no other place to split the branches would be more even
    const leaves = (b: number): number => {
      const kids = parent.flatMap((p, k) => (p === b ? [k] : []));
      return kids.length ? kids.reduce((n, k) => n + leaves(k), 0) : 1;
    };
    const weights = branches.map(leaves);
    const diff = (k: number) => Math.abs(weights.slice(0, k).reduce((a, b) => a + b, 0) - weights.slice(k).reduce((a, b) => a + b, 0));
    for (let k = 1; k <= branches.length; k++) assert.ok(diff(right.length) <= diff(k), `seed ${seed}: splitting after ${k} is more even`);
  }
});

test("a lone root, and a mind map with one branch, lay out without a left side", () => {
  const lone = layoutTree([{ id: "a", width: 120, height: 50 }], [null], "mind");
  assert.deepEqual([...lone.centres.values()], [{ x: 0, y: 0 }]);
  const one = layoutTree([{ id: "a", width: 202, height: 202 }, { id: "b", width: 120, height: 50 }], [null, 0], "mind");
  assert.ok(one.centres.get("b")!.x > 0);
  assert.deepEqual(one.routes[1], [{ x: 0, y: 0 }, { x: one.centres.get("b")!.x, y: 0 }], "straight across");
});
