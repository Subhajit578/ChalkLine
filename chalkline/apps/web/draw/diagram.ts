import type { Shape } from "./Game";
import { graphOf, type BoxOf, type GraphEdge } from "./graph.ts";

/**
 * A board read as diagrams, for the AI to read and for export: graph.ts's
 * boxes and lines with sequence diagrams told apart, each box given a short
 * ref (n1, n2… in board order) that prompts and exports use instead of its
 * id, and what can't be read counted. Pure. An image is a node too, named by
 * the words on it; the server adds what's in the picture by its `hash`.
 */

export type NodeShape = "box" | "diamond" | "parallelogram" | "triangle" | "cylinder" | "circle" | "image";
/** `x` and `y` are its centre, which `layoutOf` reads the drawing's direction from. */
export type DiagramNode = { id: string; ref: string; name: string; shape: NodeShape; parent: string | null; x: number; y: number; hash?: string };
export type DiagramLink = { id: string; from: string; to: string; label: string; directed: boolean; dashed: boolean };
/** `from` and `to` are indexes into the sequence's participants. */
export type Message = { id: string; from: number; to: number; label: string; reply: boolean };
/** Participants left to right, messages top to bottom. */
export type Sequence = { participants: DiagramNode[]; messages: Message[] };
export type LooseLine = { id: string; from: string | null; to: string | null; label: string; directed: boolean };
export type Diagram = {
  nodes: DiagramNode[];
  links: DiagramLink[];
  sequences: Sequence[];
  loose: LooseLine[];
  words: { id: string; text: string }[];
  other: { freehand: number };
};

const KINDS: Record<string, NodeShape> = { rhombus: "diamond", parallelogram: "parallelogram", triangle: "triangle", cylinder: "cylinder" };

/** A lifeline: a plain line hanging from a box with nothing at its other end, the lines follow.ts carries. */
const hangs = (e: GraphEdge) =>
  e.shape.type === "line" && ((e.from !== null && e.to === null && e.toLine === null) || (e.to !== null && e.from === null && e.fromLine === null));

export function diagramOf(shapes: Shape[], boxOf: BoxOf): Diagram {
  const graph = graphOf(shapes, boxOf);
  const refs = new Map(graph.nodes.map((n, i) => [n.shape.id, `n${i + 1}`]));
  const ref = (id: string | null) => (id === null ? null : (refs.get(id) ?? null));
  const all = new Map<string, DiagramNode>(
    graph.nodes.map((n) => {
      const b = boxOf(n.shape);
      const node: DiagramNode = {
        id: n.shape.id,
        ref: refs.get(n.shape.id)!,
        // a label and words written inside the box as well: both, so nothing on the board is lost
        name: [n.shape.type !== "image" && n.shape.label?.trim(), n.words.map((t) => t.text.trim()).join("\n")].filter(Boolean).join("\n"),
        shape: n.shape.type === "image" ? "image" : n.shape.type === "circle" ? "circle" : (KINDS[n.shape.kind ?? ""] ?? "box"),
        parent: ref(n.parent),
        x: (b.left + b.right) / 2,
        y: (b.top + b.bottom) / 2,
        ...(n.shape.type === "image" && { hash: n.shape.hash }),
      };
      return [n.shape.id, node];
    })
  );

  // sequence diagrams: lines hanging from boxes (never images), and the arrows running between them
  const owner = new Map(
    graph.loose.filter((e) => hangs(e) && all.get((e.from ?? e.to)!)!.shape !== "image").map((e) => [e.shape.id, (e.from ?? e.to)!]),
  );
  const sent = graph.loose.filter((e) => e.fromLine !== null && e.toLine !== null && owner.has(e.fromLine) && owner.has(e.toLine));
  const root = new Map<string, string>();
  const find = (x: string): string => {
    while (root.get(x) !== x) x = root.get(x)!;
    return x;
  };
  for (const e of sent) {
    const [a, b] = [owner.get(e.fromLine!)!, owner.get(e.toLine!)!];
    if (!root.has(a)) root.set(a, a);
    if (!root.has(b)) root.set(b, b);
    root.set(find(a), find(b));
  }
  const centreX = (id: string) => all.get(id)!.x;
  const sequences: Sequence[] = [];
  const groups = new Map<string, string[]>();
  for (const id of root.keys()) groups.set(find(id), [...(groups.get(find(id)) ?? []), id]);
  for (const ids of groups.values()) {
    const order = [...ids].sort((a, b) => centreX(a) - centreX(b));
    const at = (line: string) => order.indexOf(owner.get(line)!);
    const messages = sent
      .filter((e) => ids.includes(owner.get(e.fromLine!)!))
      .sort((a, b) => a.shape.points[0]!.y - b.shape.points[0]!.y || a.shape.points[0]!.x - b.shape.points[0]!.x)
      .map((e) => ({ id: e.shape.id, from: at(e.fromLine!), to: at(e.toLine!), label: e.label, reply: e.shape.dashed === true }));
    sequences.push({ participants: order.map((id) => all.get(id)!), messages });
  }
  const participants = new Set(root.keys());
  const structural = new Set([...sent.map((e) => e.shape.id), ...[...owner].filter(([, box]) => participants.has(box)).map(([line]) => line)]);

  const used = new Set([...graph.nodes, ...graph.edges, ...graph.loose].flatMap((x) => x.words.map((t) => t.id)));
  return {
    nodes: graph.nodes.filter((n) => !participants.has(n.shape.id)).map((n) => all.get(n.shape.id)!),
    links: graph.edges.map((e) => ({
      id: e.shape.id,
      from: ref(e.from)!,
      to: ref(e.to)!,
      label: e.label,
      directed: e.shape.type === "arrow",
      dashed: e.shape.dashed === true,
    })),
    sequences,
    loose: graph.loose
      .filter((e) => !structural.has(e.shape.id))
      .map((e) => ({ id: e.shape.id, from: ref(e.from), to: ref(e.to), label: e.label, directed: e.shape.type === "arrow" })),
    words: shapes.flatMap((s) => (s.type === "text" && s.text.trim() && !used.has(s.id) ? [{ id: s.id, text: s.text.trim() }] : [])),
    other: { freehand: shapes.filter((s) => s.type === "pencil").length },
  };
}

export type Tree = { node: DiagramNode; children: Tree[] };
/**
 * The one diagram an export writes. A flow holds every box not in a tree,
 * groups and all; an org chart's children run left to right, a mind map's
 * top to bottom.
 */
export type Layout =
  | { kind: "flow"; direction: "TD" | "LR"; nodes: DiagramNode[]; links: DiagramLink[] }
  | { kind: "org" | "mind"; tree: Tree; nodes: DiagramNode[]; links: DiagramLink[] }
  | { kind: "sequence"; sequence: Sequence };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstLine = (name: string) => {
  const line = name.split("\n")[0]!.trim();
  return line.length > 30 ? `${line.slice(0, 29)}…` : line;
};

/**
 * What a board exports as, and what it leaves out. Boxes joined by lines or
 * groups are one piece; a piece of plain lines with no words, forming one
 * tree, is an org chart if it hangs down from its top box, or a mind map if
 * it spreads both ways from a topic. Every other piece joins one flowchart.
 * When the board holds several diagrams, the biggest is written and the rest
 * are named among what's left out. Null when there's nothing to write.
 */
export function layoutOf(diagram: Diagram): { layout: Layout | null; leftOut: string[] } {
  // exports leave images out, with whatever joins them, and a box drawn on one is just a box
  const images = new Set(diagram.nodes.filter((n) => n.shape === "image").map((n) => n.ref));
  const toImages = diagram.links.filter((l) => images.has(l.from) || images.has(l.to)).length;
  const d: Diagram = {
    ...diagram,
    nodes: diagram.nodes.flatMap((n) => (images.has(n.ref) ? [] : [n.parent && images.has(n.parent) ? { ...n, parent: null } : n])),
    links: diagram.links.filter((l) => !images.has(l.from) && !images.has(l.to)),
  };
  const byRef = new Map(d.nodes.map((n) => [n.ref, n]));
  const root = new Map(d.nodes.map((n) => [n.ref, n.ref]));
  const find = (x: string): string => {
    while (root.get(x) !== x) x = root.get(x)!;
    return x;
  };
  const join = (a: string, b: string) => root.set(find(a), find(b));
  for (const l of d.links) join(l.from, l.to);
  for (const n of d.nodes) if (n.parent) join(n.ref, n.parent);
  const pieces = new Map<string, DiagramNode[]>();
  for (const n of d.nodes) pieces.set(find(n.ref), [...(pieces.get(find(n.ref)) ?? []), n]);

  const found: { size: number; layout: Layout; name: string }[] = [];
  const flow = new Set<string>();
  for (const nodes of pieces.values()) {
    const refs = new Set(nodes.map((n) => n.ref));
    const links = d.links.filter((l) => refs.has(l.from));
    const tree = treeOf(nodes, links, byRef);
    if (!tree) refs.forEach((r) => flow.add(r));
    else {
      const name = firstLine(tree.tree.node.name);
      found.push({
        size: nodes.length + links.length,
        layout: { ...tree, nodes, links },
        name: tree.kind === "org" ? `an org chart under "${name}"` : `a mind map of "${name}"`,
      });
    }
  }
  if (flow.size) {
    const nodes = d.nodes.filter((n) => flow.has(n.ref));
    const links = d.links.filter((l) => flow.has(l.from));
    const vertical = links.filter((l) => {
      const [a, b] = [byRef.get(l.from)!, byRef.get(l.to)!];
      return Math.abs(b.y - a.y) >= Math.abs(b.x - a.x);
    }).length;
    found.unshift({
      size: nodes.length + links.length,
      layout: { kind: "flow", direction: vertical * 2 >= links.length ? "TD" : "LR", nodes, links },
      name: links.length ? `a flowchart of ${plural(nodes.length, "box", "boxes")}` : plural(nodes.length, "box", "boxes"),
    });
  }
  for (const sequence of d.sequences) {
    found.push({
      size: sequence.participants.length + sequence.messages.length,
      layout: { kind: "sequence", sequence },
      name: `a sequence diagram of ${plural(sequence.participants.length, "participant")}`,
    });
  }

  const chosen = found.reduce<(typeof found)[number] | null>((best, f) => (!best || f.size > best.size ? f : best), null);
  const arrows = d.loose.filter((l) => l.directed).length;
  const leftOut = [
    ...found.filter((f) => f !== chosen).map((f) => f.name),
    ...(arrows ? [`${plural(arrows, "arrow")} with a free end`] : []),
    ...(d.loose.length > arrows ? [`${plural(d.loose.length - arrows, "line")} with a free end`] : []),
    ...(d.words.length ? [`${plural(d.words.length, "piece")} of free text`] : []),
    ...(d.other.freehand ? [plural(d.other.freehand, "freehand drawing")] : []),
    ...(images.size ? [plural(images.size, "image")] : []),
    ...(toImages ? [plural(toImages, "arrow or line to an image", "arrows or lines to images")] : []),
  ];
  return { layout: chosen?.layout ?? null, leftOut };
}

/** An org chart or a mind map, if the piece is one: plain lines without words, one tree. */
function treeOf(nodes: DiagramNode[], links: DiagramLink[], byRef: Map<string, DiagramNode>): { kind: "org" | "mind"; tree: Tree } | null {
  // a piece is connected, so one line fewer than boxes makes it a tree; a group never is one
  if (nodes.length < 2 || links.length !== nodes.length - 1) return null;
  if (links.some((l) => l.directed || l.label) || nodes.some((n) => n.parent)) return null;
  const near = new Map<DiagramNode, DiagramNode[]>(nodes.map((n) => [n, []]));
  for (const l of links) {
    const [a, b] = [byRef.get(l.from)!, byRef.get(l.to)!];
    near.get(a)!.push(b);
    near.get(b)!.push(a);
  }
  const grow = (node: DiagramNode, from: DiagramNode | null, order: (a: DiagramNode, b: DiagramNode) => number): Tree => ({
    node,
    children: near.get(node)!.filter((c) => c !== from).sort(order).map((c) => grow(c, node, order)),
  });

  const top = nodes.reduce((a, b) => (b.y < a.y ? b : a));
  const org = grow(top, null, (a, b) => a.x - b.x);
  const hangs = (t: Tree): boolean => t.children.every((c) => c.node.y > t.node.y && hangs(c));
  if (hangs(org)) return { kind: "org", tree: org };

  // a topic: every line out of it leads steadily away, left or right, and both ways are taken
  const away = (from: DiagramNode, to: DiagramNode, side: number): boolean =>
    Math.sign(to.x - from.x) === side && near.get(to)!.every((next) => next === from || away(to, next, side));
  const topics = nodes.filter((n) => {
    const sides = near.get(n)!.map((c) => Math.sign(c.x - n.x));
    return sides.includes(-1) && sides.includes(1) && near.get(n)!.every((c, i) => sides[i] !== 0 && away(n, c, sides[i]!));
  });
  // with one branch a side, a branch passes too: a circle first (the AI's topic is one), then the tree's middle
  const depth = (t: Tree): number => 1 + Math.max(0, ...t.children.map(depth));
  const [best] = topics
    .map((n) => ({ n, tree: grow(n, null, (a, b) => a.y - b.y) }))
    .sort((a, b) => Number(b.n.shape === "circle") - Number(a.n.shape === "circle") || depth(a.tree) - depth(b.tree) || near.get(b.n)!.length - near.get(a.n)!.length);
  return best ? { kind: "mind", tree: best.tree } : null;
}
