import { layoutOf, type Diagram, type DiagramLink, type DiagramNode, type NodeShape, type Sequence, type Tree } from "./diagram.ts";

/**
 * A board as PlantUML text. Pure. PlantUML reads Creole in every label
 * (**bold**, <img:…>), so board text keeps quotes, tags, backslashes and
 * tildes as <U+…> characters, its other markup escaped with "~", and no
 * "/'" to open a comment.
 */
export function toPlantUml(diagram: Diagram): { text: string; leftOut: string[] } {
  const { layout, leftOut } = layoutOf(diagram);
  if (!layout) return { text: "", leftOut };
  const lines =
    layout.kind === "sequence" ? sequence(layout.sequence)
    : layout.kind === "flow" ? flowchart(layout.direction, layout.nodes, layout.links)
    : tree(layout.kind, layout.tree);
  return { text: `${lines.join("\n")}\n`, leftOut };
}

const unicode = (c: string) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`;
/** Board text without its line breaks' meaning: those are the caller's. */
const creole = (text: string) =>
  text.trim().replace(/["<\\~]/g, unicode).replace(/\*\*|\/\/|--|__/g, "~$&").replace(/\/'/g, `/${unicode("'")}`);
/** On one line, a line break written as \n. */
const label = (text: string) => creole(text).replace(/\r?\n/g, "\\n");
const quoted = (text: string) => `"${label(text) || " "}"`;

// images never get here (layoutOf leaves them out); the entry is for the type
const ELEMENTS: Record<NodeShape, string> = {
  image: "rectangle",
  box: "rectangle",
  // PlantUML has no diamond or parallelogram: the nearest it has
  diamond: "hexagon",
  parallelogram: "rectangle",
  circle: "usecase",
  cylinder: "database",
  triangle: "rectangle",
};

function flowchart(direction: "TD" | "LR", nodes: DiagramNode[], links: DiagramLink[]): string[] {
  const lines = ["@startuml", direction === "TD" ? "top to bottom direction" : "left to right direction"];
  const inside = new Map<string | null, DiagramNode[]>();
  for (const n of nodes) inside.set(n.parent, [...(inside.get(n.parent) ?? []), n]);
  const write = (n: DiagramNode, depth: number) => {
    const pad = "  ".repeat(depth);
    const children = inside.get(n.ref);
    const element = `${ELEMENTS[n.shape]} ${quoted(n.name)} as ${n.ref}${n.shape === "parallelogram" ? " <<input/output>>" : ""}`;
    if (!children) {
      lines.push(`${pad}${element}`);
      return;
    }
    lines.push(`${pad}rectangle ${quoted(n.name)} as ${n.ref} {`);
    children.forEach((c) => write(c, depth + 1));
    lines.push(`${pad}}`);
  };
  (inside.get(null) ?? []).forEach((n) => write(n, 0));
  for (const l of links) {
    const arrow = l.dashed ? (l.directed ? "..>" : "..") : l.directed ? "-->" : "--";
    lines.push(`${l.from} ${arrow} ${l.to}${l.label.trim() ? ` : ${label(l.label)}` : ""}`);
  }
  lines.push("@enduml");
  return lines;
}

function sequence(s: Sequence): string[] {
  const id = (i: number) => `p${i + 1}`;
  return [
    "@startuml",
    ...s.participants.map((p, i) => `participant ${quoted(p.name)} as ${id(i)}`),
    ...s.messages.map((m) => `${id(m.from)} ${m.reply ? "-->" : "->"} ${id(m.to)}${m.label.trim() ? ` : ${label(m.label)}` : ""}`),
    "@enduml",
  ];
}

/**
 * An org chart as a work breakdown (children left to right), a mind map
 * with its left branches marked "-". A name of several lines is written
 * between ":" and ";".
 */
function tree(kind: "org" | "mind", root: Tree): string[] {
  const [start, end] = kind === "org" ? ["@startwbs", "@endwbs"] : ["@startmindmap", "@endmindmap"];
  const lines = [start];
  const write = (t: Tree, marks: string) => {
    const text = creole(t.node.name);
    lines.push(text.includes("\n") ? `${marks}:${text.replace(/;/g, unicode)};` : `${marks} ${text || unicode("\u00a0")}`);
  };
  const walk = (t: Tree, mark: string, depth: number) => {
    write(t, mark.repeat(depth));
    t.children.forEach((c) => walk(c, mark, depth + 1));
  };
  if (kind === "org") walk(root, "*", 1);
  else {
    write(root, "+");
    root.children.filter((c) => c.node.x > root.node.x).forEach((c) => walk(c, "+", 2));
    root.children.filter((c) => c.node.x < root.node.x).forEach((c) => walk(c, "-", 2));
  }
  lines.push(end);
  return lines;
}
