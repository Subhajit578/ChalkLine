import type { Shape } from "./Game";
import { diagramOf, type DiagramLink, type DiagramNode } from "./diagram.ts";
import type { BoxOf } from "./graph.ts";

/**
 * A board as lines to read aloud, or to list for a screen reader: a sentence
 * or two a line, with the shapes to highlight while it's said. Pure, on top
 * of diagram.ts. No model is asked.
 */
export type BoardLine = { text: string; ids: string[] };

/** How far apart two things can be, up and down, and still be read as one row, left to right. */
const ROW = 16;

const ENDS = /[.!?…:;]$/;
/** Words as they're said: a line break is a space. */
const flat = (words: string) => words.split("\n").map((l) => l.trim()).filter(Boolean).join(" ");
const sentence = (words: string) => (ENDS.test(words) ? words : `${words}.`);
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const put = <K, V>(map: Map<K, V[]>, key: K, value: V) => void (map.get(key)?.push(value) ?? map.set(key, [value]));

/** Top to bottom, and left to right among those within ROW of level. */
function inReadingOrder<T extends { x: number; y: number }>(items: T[]): T[] {
  const down = [...items].sort((a, b) => a.y - b.y);
  const out: T[] = [];
  for (let i = 0; i < down.length; ) {
    let j = i + 1;
    while (j < down.length && down[j]!.y - down[i]!.y <= ROW) j++;
    for (const item of down.slice(i, j).sort((a, b) => a.x - b.x)) out.push(item);
    i = j;
  }
  return out;
}

/**
 * The lines of a board, or of a selection: `name` opens it. Boxes come
 * first, each once, following the arrows from the boxes nothing points at;
 * then sequence diagrams, loose text, and a count of what has no words.
 * `described` holds the descriptions of images, by hash.
 */
export function linesOf(shapes: Shape[], boxOf: BoxOf, name: string, described: ReadonlyMap<string, string> = new Map()): BoardLine[] {
  const lines: BoardLine[] = [{ text: sentence(flat(name)), ids: [] }];
  if (shapes.length === 0) return [...lines, { text: "This board is empty.", ids: [] }];
  const d = diagramOf(shapes, boxOf);

  const byRef = new Map<string, DiagramNode>();
  for (const n of d.nodes) byRef.set(n.ref, n);
  const boxes = new Set(byRef.keys());
  for (const s of d.sequences) for (const p of s.participants) byRef.set(p.ref, p);
  const called = (n: DiagramNode | undefined) => (n && flat(n.name)) || (n?.shape === "image" ? "an image" : "a box with no words");

  // a box drawn on a picture is just a box, and so is one inside a sequence diagram's participant
  const parentOf = (n: DiagramNode) => (n.parent && boxes.has(n.parent) && byRef.get(n.parent)!.shape !== "image" ? n.parent : null);
  const inside = new Map<string | null, DiagramNode[]>();
  for (const n of d.nodes) put(inside, parentOf(n), n);

  // what each box says of its lines: its arrows out, and its plain lines, which whichever end is read first says
  const says = new Map<string, DiagramLink[]>();
  const joined = new Set<string>();
  // the order boxes are read in follows the lines between the boxes of one group, a line into a group counting as one to the group
  const between = new Map<string | null, DiagramLink[]>();
  const ancestry = (ref: string) => {
    const chain = [ref];
    for (let up = parentOf(byRef.get(ref)!); up; up = parentOf(byRef.get(up)!)) chain.unshift(up);
    return chain;
  };
  for (const l of d.links) {
    for (const ref of new Set(l.directed ? [l.from] : [l.from, l.to])) put(says, ref, l);
    joined.add(l.from).add(l.to);
    if (!boxes.has(l.from) || !boxes.has(l.to)) continue;
    const [a, b] = [ancestry(l.from), ancestry(l.to)];
    const i = a.findIndex((ref, at) => ref !== b[at]);
    if (i < 0 || i >= b.length) continue;
    const level = i === 0 ? null : a[i - 1]!;
    put(between, level, { ...l, from: a[i]!, to: b[i]! });
  }

  /** The boxes of one group (or of the board, for null) in the order they're read. */
  const ordered = (level: string | null): DiagramNode[] => {
    const nodes = inReadingOrder(inside.get(level) ?? []);
    const next = new Map<string, string[]>();
    const pointedAt = new Set<string>();
    const linked = new Set<string>();
    for (const l of between.get(level) ?? []) {
      put(next, l.from, l.to);
      if (l.directed) pointedAt.add(l.to);
      else put(next, l.to, l.from);
      linked.add(l.from).add(l.to);
    }
    const seen = new Set<string>();
    const out: DiagramNode[] = [];
    // a box is read once, so a loop can't go round for ever
    const follow = (start: DiagramNode) => {
      const stack = [start];
      while (stack.length) {
        const n = stack.pop()!;
        if (seen.has(n.ref)) continue;
        seen.add(n.ref);
        out.push(n);
        const far = (m: DiagramNode) => Math.hypot(m.x - n.x, m.y - n.y);
        const near = (next.get(n.ref) ?? []).map((ref) => byRef.get(ref)!).filter((m) => !seen.has(m.ref)).sort((a, b) => far(a) - far(b));
        for (let i = near.length - 1; i >= 0; i--) stack.push(near[i]!);
      }
    };
    for (const n of nodes) if (linked.has(n.ref) && !pointedAt.has(n.ref)) follow(n);
    for (const n of nodes) if (linked.has(n.ref)) follow(n);
    for (const n of nodes) follow(n);
    return out;
  };

  const said = new Set<string>();
  const empty: string[] = [];
  const lineOf = (n: DiagramNode): BoardLine | null => {
    const words = flat(n.name);
    const group = inside.has(n.ref);
    if (!words && !group && n.shape !== "image" && !joined.has(n.ref)) {
      empty.push(n.id);
      return null;
    }
    const about = n.shape === "image" && n.hash ? described.get(n.hash) : undefined;
    const parts = [
      n.shape === "image"
        ? sentence(`An image${words ? `, ${words}` : ""}${about ? `: ${flat(about)}` : ""}`)
        : group
          ? sentence(words ? `A group: ${words}` : "A group")
          : n.shape !== "diamond"
            ? sentence(words || "A box with no words")
            : !words
              ? "A decision with no words."
              : ENDS.test(words)
                ? `${words} A decision.`
                : `${words}, a decision.`,
    ];
    const mine = (says.get(n.ref) ?? []).filter((l) => !said.has(l.id));
    for (const l of mine) said.add(l.id);
    const other = (l: DiagramLink) => byRef.get(l.directed || l.from === n.ref ? l.to : l.from);
    const far = (l: DiagramLink) => Math.hypot((other(l)?.x ?? n.x) - n.x, (other(l)?.y ?? n.y) - n.y);
    mine.sort((a, b) => far(a) - far(b));
    for (const directed of [true, false]) {
      const verb = directed ? "leads to" : "joined to";
      const plain = mine.filter((l) => l.directed === directed && !flat(l.label));
      if (plain.length) parts.push(sentence(`${verb[0]!.toUpperCase()}${verb.slice(1)} ${list(plain.map((l) => called(other(l))))}`));
      for (const l of mine) {
        const label = flat(l.label).replace(/[.:;,]+$/, "");
        if (l.directed === directed && label) parts.push(sentence(`${label}: ${verb} ${called(other(l))}`));
      }
    }
    return { text: parts.join(" "), ids: [n.id, ...mine.map((l) => l.id)] };
  };

  // a group is said before the boxes it holds
  const todo = ordered(null).reverse();
  while (todo.length) {
    const n = todo.pop()!;
    const line = lineOf(n);
    if (line) lines.push(line);
    if (!inside.has(n.ref)) continue;
    const held = ordered(n.ref);
    for (let i = held.length - 1; i >= 0; i--) todo.push(held[i]!);
  }

  for (const s of d.sequences) {
    const names = s.participants.map(called);
    lines.push({
      text: `A sequence diagram ${names.length > 1 ? "between" : "with only"} ${list(names)}.`,
      ids: s.participants.map((p) => p.id),
    });
    for (const m of s.messages) {
      const [from, to] = [names[m.from]!, names[m.to]!];
      const who = m.from === m.to ? `${from} to itself` : m.reply ? `${from} replies to ${to}` : `${from} to ${to}`;
      const label = flat(m.label);
      lines.push({ text: sentence(label ? `${who}: ${label}` : who), ids: [m.id] });
    }
  }

  // loose text, and the words beside a line that joins nothing
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const placed = (id: string, text: string) => {
    const box = boxOf(byId.get(id)!);
    return { id, text, x: box.left, y: box.top };
  };
  const loose = [...d.words.map((w) => placed(w.id, w.text)), ...d.loose.filter((l) => flat(l.label)).map((l) => placed(l.id, l.label))];
  for (const t of inReadingOrder(loose)) lines.push({ text: sentence(flat(t.text)), ids: [t.id] });

  const freehand = shapes.filter((s) => s.type === "pencil").map((s) => s.id);
  const arrows = d.loose.filter((l) => l.directed).length;
  const rest = [
    empty.length && count(empty.length, "box with no words", "boxes with no words"),
    freehand.length && count(freehand.length, "freehand drawing", "freehand drawings"),
    arrows && count(arrows, "arrow that joins nothing", "arrows that join nothing"),
    d.loose.length > arrows && count(d.loose.length - arrows, "line that joins nothing", "lines that join nothing"),
  ].filter((part): part is string => !!part);
  if (rest.length) {
    lines.push({ text: `${lines.length > 1 ? "Also here" : "Here"}: ${list(rest)}.`, ids: [...empty, ...freehand, ...d.loose.map((l) => l.id)] });
  }
  return lines;
}

/**
 * A line cut into pieces of at most `limit` characters for the speech
 * engine, which stops a long one partway: at the last sentence end that
 * fits, else the last comma, else the last space. No word is split, so a
 * word longer than the limit is a piece of its own.
 */
export function utterancesOf(text: string, limit = 160): string[] {
  const out: string[] = [];
  let rest = text.replace(/\s+/g, " ").trim();
  while (rest.length > limit) {
    const head = rest.slice(0, limit + 1);
    const after = (marks: RegExp) => [...head.matchAll(marks)].at(-1)?.index;
    const mark = after(/[.!?…](?= )/g) ?? after(/[,;:](?= )/g);
    const space = head.lastIndexOf(" ");
    const cut = mark !== undefined ? mark + 1 : space > 0 ? space : rest.indexOf(" ", limit) < 0 ? rest.length : rest.indexOf(" ", limit);
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}
