import type { FlowNode, Point } from "./flow";

/**
 * Org charts and mind maps: one tree from what the model sent, then where
 * each node goes and the line up to its parent. Pure geometry on boxes, like
 * flow.ts; drawTools.ts turns it into shapes.
 */

export type TreeLayout = {
  /** each node's centre, in whole pixels */
  centres: Map<string, Point>;
  /**
   * each node's line from its parent, null for the root: right angles only,
   * starting inside the parent and ending inside the node, on the line it
   * leaves or enters by, for the caller to cut back to the outlines
   */
  routes: (Point[] | null)[];
};

const GAPS = {
  org: { sibling: 30, row: 70 },
  mind: { sibling: 16, row: 70 },
};

/**
 * One tree from nodes that each name their parent. The first node without
 * one is the root; any other without one, or whose parent is unknown or
 * itself, hangs from the root, and so does the first node found on each
 * cycle. `order` is breadth first from the root, children in the order given.
 */
export function treeOf(nodes: { id: string; parent?: string }[]): { order: number[]; parent: (number | null)[] } {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const found = nodes.findIndex((n) => n.parent === undefined);
  const root = found < 0 ? 0 : found;
  const parent = nodes.map((n, i): number | null => {
    if (i === root) return null;
    const p = n.parent === undefined ? undefined : index.get(n.parent);
    return p === undefined || p === i ? root : p;
  });
  // walk up from each node: reaching the root is fine, walking back into the walk is a cycle, cut where it closes
  const state = nodes.map((_, i): "unknown" | "walking" | "reaches" => (i === root ? "reaches" : "unknown"));
  nodes.forEach((_, i) => {
    const walk: number[] = [];
    let at = i;
    while (state[at] === "unknown") {
      state[at] = "walking";
      walk.push(at);
      at = parent[at]!;
    }
    if (state[at] === "walking") parent[at] = root;
    for (const w of walk) state[w] = "reaches";
  });
  const kids = childrenOf(parent);
  const order = [root];
  for (let q = 0; q < order.length; q++) order.push(...kids[order[q]!]!);
  return { order, parent };
}

/**
 * Where a tree's nodes go, given breadth first with the root at 0 and each
 * parent before its children. An org chart runs down. A mind map has its
 * root in the middle and its branches split between its right and its left,
 * as many leaves each side as can be, each side running outward and read
 * clockwise from the top right.
 */
export function layoutTree(nodes: FlowNode[], parent: (number | null)[], style: "org" | "mind"): TreeLayout {
  if (style === "org") return tidy(nodes, parent, "down", GAPS.org);
  const kids = childrenOf(parent);
  const leaves = nodes.map(() => 0);
  for (let i = nodes.length - 1; i >= 0; i--) {
    leaves[i] = kids[i]!.length ? kids[i]!.reduce((n, k) => n + leaves[k]!, 0) : 1;
  }
  const branches = kids[0]!;
  const total = branches.reduce((n, b) => n + leaves[b]!, 0);
  // the first k branches go right; ties go right, where reading starts
  let k = branches.length;
  let best = Infinity;
  let sum = 0;
  branches.forEach((b, i) => {
    sum += leaves[b]!;
    const diff = Math.abs(total - 2 * sum);
    if (diff <= best) [best, k] = [diff, i + 1];
  });

  const centres = new Map<string, Point>();
  const routes: (Point[] | null)[] = nodes.map(() => null);
  const side = (chosen: number[], mirror: boolean) => {
    // the root, the chosen branches and everything under them, still breadth first
    const keep = [0];
    for (let q = 0; q < keep.length; q++) keep.push(...(keep[q] === 0 ? chosen : kids[keep[q]!]!));
    const at = new Map(keep.map((i, j) => [i, j]));
    const out = tidy(keep.map((i) => nodes[i]!), keep.map((i) => (i === 0 ? null : at.get(parent[i]!)!)), "right", GAPS.mind);
    const root = out.centres.get(nodes[0]!.id)!;
    // subtracting, never negating, so the root stays at 0 rather than -0
    const place = (p: Point) => ({ x: mirror ? root.x - p.x : p.x - root.x, y: p.y - root.y });
    keep.forEach((i, j) => {
      centres.set(nodes[i]!.id, place(out.centres.get(nodes[i]!.id)!));
      if (i !== 0) routes[i] = out.routes[j]!.map(place);
    });
  };
  side(branches.slice(0, k), false);
  if (k < branches.length) side(branches.slice(k).reverse(), true);
  return { centres, routes };
}

function childrenOf(parent: (number | null)[]): number[][] {
  const kids: number[][] = parent.map(() => []);
  parent.forEach((p, i) => p !== null && kids[p]!.push(i));
  return kids;
}

/**
 * A tree running down: rows by depth, each subtree in a band of its own,
 * siblings' bands side by side and each parent centred over its first and
 * last child. A line drops from its parent to the middle of the gap below,
 * runs across and drops into its child, so it never meets a box: nothing
 * sits in a gap, and each parent's lines stay inside its band. Running
 * right, it is laid out the same with every box turned, then turned back.
 */
function tidy(nodes: FlowNode[], parent: (number | null)[], direction: "down" | "right", gaps: { sibling: number; row: number }): TreeLayout {
  const across = direction === "right";
  const w = nodes.map((n) => (across ? n.height : n.width));
  const h = nodes.map((n) => (across ? n.width : n.height));
  const kids = childrenOf(parent);
  const depth = parent.map(() => 0);
  parent.forEach((p, i) => p !== null && (depth[i] = depth[p]! + 1));
  const rowH: number[] = [];
  depth.forEach((d, i) => (rowH[d] = Math.max(rowH[d] ?? 0, h[i]!)));
  const rowY: number[] = [];
  rowH.forEach((rh, d) => (rowY[d] = d === 0 ? rh / 2 : rowY[d - 1]! + rowH[d - 1]! / 2 + gaps.row + rh / 2));

  const x = nodes.map(() => 0);
  const members = nodes.map((_, i) => [i]);
  // lays out i's subtree from 0 and returns the band it needs
  const band = (i: number): [number, number] => {
    const ks = kids[i]!;
    if (!ks.length) {
      x[i] = w[i]! / 2;
      return [0, w[i]!];
    }
    let at = 0;
    for (const k of ks) {
      const [lo, hi] = band(k);
      for (const m of members[k]!) x[m] = x[m]! + at - lo;
      members[i]!.push(...members[k]!);
      at += hi - lo + gaps.sibling;
    }
    x[i] = (x[ks[0]!]! + x[ks.at(-1)!]!) / 2;
    return [Math.min(0, x[i]! - w[i]! / 2), Math.max(at - gaps.sibling, x[i]! + w[i]! / 2)];
  };
  const [lo] = band(0);
  const at = nodes.map((_, i) => ({ x: Math.round(x[i]! - lo), y: rowY[depth[i]!]! }));

  const routes = nodes.map((_, i): Point[] | null => {
    const p = parent[i]!;
    if (p === null) return null;
    const [a, b] = [at[p]!, at[i]!];
    const bus = rowY[depth[p]!]! + rowH[depth[p]!]! / 2 + gaps.row / 2;
    return a.x === b.x ? [a, b] : [a, { x: a.x, y: bus }, { x: b.x, y: bus }, b];
  });
  const turn = (p: Point) => (across ? { x: p.y, y: p.x } : p);
  return {
    centres: new Map(nodes.map((n, i) => [n.id, turn(at[i]!)])),
    routes: routes.map((r) => r && r.map(turn)),
  };
}
