import { layoutOf, type Diagram, type DiagramLink, type DiagramNode, type NodeShape, type Sequence, type Tree } from "./diagram.ts";

/**
 * A board as Mermaid text. Pure. Mermaid reads `#38;` as "&" everywhere, so
 * board text keeps every character it could mistake for syntax as one of
 * those, and its line breaks as <br>.
 */
export function toMermaid(diagram: Diagram): { text: string; leftOut: string[] } {
  const { layout, leftOut } = layoutOf(diagram);
  if (!layout) return { text: "", leftOut };
  const lines =
    layout.kind === "sequence" ? sequence(layout.sequence)
    : layout.kind === "mind" ? mindmap(layout.tree)
    : flowchart(layout.kind === "flow" ? layout.direction : "TD", layout.nodes, layout.links);
  return { text: `${lines.join("\n")}\n`, leftOut };
}

const entities = (text: string, unsafe: RegExp) =>
  text.trim().replace(unsafe, (c) => `#${c.codePointAt(0)};`).replace(/\r?\n/g, "<br>");
/** Inside a quoted label: only what ends the quote, starts an entity or reads as HTML. */
const quoted = (text: string) => `"${entities(text, /[#"&<>`]/gu) || " "}"`;
/** A sequence diagram's names and messages aren't quoted, so anything but plain words and common marks. */
const bare = (text: string) => entities(text, /[^\p{L}\p{N} .!?'()/+*_@$[\]{}|~^\n]/gu);

// images never get here (layoutOf leaves them out); the entry is for the type
const SHAPES: Record<NodeShape, [string, string]> = {
  image: ["[", "]"],
  box: ["[", "]"],
  diamond: ["{", "}"],
  circle: ["((", "))"],
  parallelogram: ["[/", "/]"],
  cylinder: ["[(", ")]"],
  // classic Mermaid has no triangle
  triangle: ["[", "]"],
};

function flowchart(direction: "TD" | "LR", nodes: DiagramNode[], links: DiagramLink[]): string[] {
  const lines = [`flowchart ${direction}`];
  const inside = new Map<string | null, DiagramNode[]>();
  for (const n of nodes) inside.set(n.parent, [...(inside.get(n.parent) ?? []), n]);
  // a box is placed in the group where it's first written, so every box comes before any link
  const write = (n: DiagramNode, depth: number) => {
    const pad = "  ".repeat(depth);
    const children = inside.get(n.ref);
    if (!children) {
      const [open, close] = SHAPES[n.shape];
      lines.push(`${pad}${n.ref}${open}${quoted(n.name)}${close}`);
      return;
    }
    lines.push(`${pad}subgraph ${n.ref} [${quoted(n.name)}]`);
    children.forEach((c) => write(c, depth + 1));
    lines.push(`${pad}end`);
  };
  (inside.get(null) ?? []).forEach((n) => write(n, 1));
  for (const l of links) {
    const arrow = l.dashed ? (l.directed ? "-.->" : "-.-") : l.directed ? "-->" : "---";
    lines.push(`  ${l.from} ${arrow}${l.label.trim() ? `|${quoted(l.label)}|` : ""} ${l.to}`);
  }
  return lines;
}

function sequence(s: Sequence): string[] {
  const id = (i: number) => `p${i + 1}`;
  return [
    "sequenceDiagram",
    ...s.participants.map((p, i) => `  participant ${id(i)}${p.name.trim() ? ` as ${bare(p.name)}` : ""}`),
    ...s.messages.map((m) => `  ${id(m.from)}${m.reply ? "-->>" : "->>"}${id(m.to)}: ${bare(m.label) || " "}`),
  ];
}

/** Read clockwise: the right side top to bottom, then the left side bottom to top. Mermaid places the sides itself. */
function mindmap(tree: Tree): string[] {
  const lines = ["mindmap", `  ${tree.node.ref}((${quoted(tree.node.name)}))`];
  const write = (t: Tree, depth: number) => {
    lines.push(`${"  ".repeat(depth)}${t.node.ref}(${quoted(t.node.name)})`);
    t.children.forEach((c) => write(c, depth + 1));
  };
  const right = tree.children.filter((c) => c.node.x > tree.node.x);
  const left = tree.children.filter((c) => c.node.x < tree.node.x).reverse();
  [...right, ...left].forEach((c) => write(c, 2));
  return lines;
}
