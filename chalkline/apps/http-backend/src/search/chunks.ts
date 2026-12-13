import { createHash } from "node:crypto";
import { LINE_HEIGHT } from "../ai/drawTools";
import { CHAR_WIDTH } from "../ai/layout/text";
import { fold } from "./match";

/** A stored shape, as the database gives it. */
export type Stored = { id: string; type: string; data: unknown };
/** A piece of a board as search reads it: the words of shapes that sit together, and which shapes. */
export type Piece = { key: string; shapeIds: string[]; text: string; folded: string };

/** The reader's version, in every key and print: raise it when a rule here changes, and every board is read again. */
export const CHUNKER = 1;
/** Shapes this close are together. Under the 30px the browser keeps a new drawing from what's there (clearSpot). */
export const NEAR = 28;
export const PIECE_CHARS = 1200;
export const MAX_PIECES = 200;

// the browser's graph.ts: an end this close to a box or line is on it (SLACK); words this close to a line are its words
const END_REACH = 12;
const WORDS_REACH = 20;
const ROW = 24;
const CELL = 256;
// a shape over this many cells is compared with everything instead
const MAX_CELLS = 64;
// a line with more points, or any line once the board's lines have this many stretches between them, is read by its two ends alone
const MAX_LINE_POINTS = 32;
const MAX_SEGMENTS = 60_000;
// grid entries and pairs looked at: a board piled on one spot, or all long lines, would otherwise cost the square of its size
const MAX_WORK = 3_000_000;
// protocol.ts keeps every coordinate within this; a stored number past it is not read
const MAX_COORD = 1e9;

type Point = { x: number; y: number };
type Box = { left: number; top: number; right: number; bottom: number };
/** A shape with a box. `words` is empty for a frame: a box or picture with nothing to read, which still joins what it holds. */
type Item = { id: string; box: Box; words: string; free: boolean };
/** A stretch of a line; `first` and `last` say which of its points is an end of the whole line. */
type Segment = { a: Point; b: Point; first: boolean; last: boolean };
type Entity = { node: number; box: Box; item?: Item; segment?: Segment };

const number = (value: unknown) => (typeof value === "number" && Math.abs(value) <= MAX_COORD ? value : NaN);
const wordsOf = (value: unknown) => (typeof value === "string" && value.trim() ? value : "");
const grown = (b: Box, by: number): Box => ({ left: b.left - by, top: b.top - by, right: b.right + by, bottom: b.bottom + by });
const overlap = (a: Box, b: Box) => a.left <= b.right && b.left <= a.right && a.top <= b.bottom && b.top <= a.bottom;
const inside = (b: Box, p: Point) => p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;

function distance(p: Point, { a, b }: Segment): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether a segment passes through a box (Liang-Barsky). */
function crosses(box: Box, { a, b }: Segment): boolean {
  let [from, to] = [0, 1];
  for (const [start, delta, low, high] of [
    [a.x, b.x - a.x, box.left, box.right],
    [a.y, b.y - a.y, box.top, box.bottom],
  ] as const) {
    if (delta === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const [t1, t2] = [(low - start) / delta, (high - start) / delta];
    from = Math.max(from, Math.min(t1, t2));
    to = Math.min(to, Math.max(t1, t2));
    if (from > to) return false;
  }
  return true;
}

const endsOf = (start: Point, end: Point): Segment[] => [
  { a: start, b: start, first: true, last: false },
  { a: end, b: end, first: false, last: true },
];

/** A stored shape as something with words, or as the stretches of a line. Anything unreadable is nothing. */
function read(shape: Stored, descriptions: ReadonlyMap<string, string>): Item | Segment[] | null {
  const d = shape.data as Record<string, unknown> | null;
  if (typeof d !== "object" || d === null || typeof shape.id !== "string") return null;
  const item = (words: string, x: number, y: number, width: number, height: number, free = false): Item | null =>
    [x, y, width, height].some(Number.isNaN) || (free && !words)
      ? null
      : { id: shape.id, words, free, box: { left: Math.min(x, x + width), top: Math.min(y, y + height), right: Math.max(x, x + width), bottom: Math.max(y, y + height) } };
  if (shape.type === "rect") return item(wordsOf(d.label), number(d.x), number(d.y), number(d.width), number(d.height));
  if (shape.type === "image") return item(wordsOf(descriptions.get(String(d.hash))), number(d.x), number(d.y), number(d.width), number(d.height));
  if (shape.type === "circle") {
    const radius = Math.abs(number(d.radius));
    return item(wordsOf(d.label), number(d.centerX) - radius, number(d.centerY) - radius, radius * 2, radius * 2);
  }
  if (shape.type === "text") {
    // the server can't measure text: the estimate the AI's layouts size their words by
    const lines = wordsOf(d.text).split("\n");
    const size = number(d.fontSize);
    const longest = lines.reduce((n, line) => Math.max(n, line.length), 0);
    return item(wordsOf(d.text), number(d.x), number(d.y), longest * size * CHAR_WIDTH, lines.length * size * LINE_HEIGHT, true);
  }
  if (shape.type !== "line" && shape.type !== "arrow") return null;
  const points = (Array.isArray(d.points) ? d.points : [])
    .map((p: Point | null) => ({ x: number(p?.x), y: number(p?.y) }))
    .filter((p) => !Number.isNaN(p.x) && !Number.isNaN(p.y));
  if (points.length < 2) return null;
  if (points.length > MAX_LINE_POINTS) return endsOf(points[0]!, points.at(-1)!);
  return points.slice(1).map((b, i) => ({ a: points[i]!, b, first: i === 0, last: i === points.length - 2 }));
}

/** Whether two things belong together: near each other, or a line that ends on one, passes free words, or rests on another line. */
function joined(p: Entity, q: Entity): boolean {
  if (p.item && q.item) return overlap(grown(p.item.box, NEAR), q.item.box);
  if (p.item || q.item) {
    const [{ box, free }, s] = p.item ? [p.item, q.segment!] : [q.item!, p.segment!];
    const reach = grown(box, END_REACH);
    return (s.first && inside(reach, s.a)) || (s.last && inside(reach, s.b)) || (free && crosses(grown(box, WORDS_REACH), s));
  }
  const [s, t] = [p.segment!, q.segment!];
  const rests = (end: Point, on: Segment) => distance(end, on) <= END_REACH;
  return (s.first && rests(s.a, t)) || (s.last && rests(s.b, t)) || (t.first && rests(t.a, s)) || (t.last && rests(t.b, s));
}

function sets(size: number) {
  const parent = Array.from({ length: size }, (_, i) => i);
  const root = (node: number): number => {
    while (parent[node] !== node) node = parent[node] = parent[parent[node]!]!;
    return node;
  };
  return { root, join: (a: number, b: number) => void (parent[root(a)] = root(b)) };
}

/**
 * Which things belong together, twice over. `tight` joins shapes with words
 * and lines; `all` lets frames join too. So a frame gathers what it holds
 * into one group, and each cluster inside is still read in one run.
 */
function groupsOf(entities: Entity[], nodes: number) {
  const [all, tight] = [sets(nodes), sets(nodes)];
  let work = 0;
  const pair = (p: Entity, q: Entity) => {
    if (p.node === q.node || !overlap(p.box, q.box)) return;
    const framed = p.item?.words === "" || q.item?.words === "";
    if (all.root(p.node) === all.root(q.node) && (framed || tight.root(p.node) === tight.root(q.node))) return;
    if (!joined(p, q)) return;
    all.join(p.node, q.node);
    if (!framed) tight.join(p.node, q.node);
  };
  const cells = new Map<number, Entity[]>();
  const big: Entity[] = [];
  const small: Entity[] = [];
  const cellOf = (value: number) => Math.floor(value / CELL);
  // world coordinates stay within a billion (protocol.ts), so a cell's column and row fit one number
  const keyOf = (cx: number, cy: number) => (cx + 5e6) * 1e7 + (cy + 5e6);
  for (const e of entities) {
    const [x0, x1, y0, y1] = [cellOf(e.box.left), cellOf(e.box.right), cellOf(e.box.top), cellOf(e.box.bottom)];
    const count = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (count > MAX_CELLS) {
      big.push(e);
      continue;
    }
    // past the budget the rest stay on their own: items come first, so it's lines that lose out
    if ((work += count) > MAX_WORK) break;
    small.push(e);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = keyOf(cx, cy);
        const cell = cells.get(key);
        if (cell) cell.push(e);
        else cells.set(key, [e]);
      }
    }
  }
  inCells: for (const [key, cell] of cells) {
    for (let i = 0; i < cell.length; i++) {
      for (let j = i + 1; j < cell.length; j++) {
        if (++work > MAX_WORK) break inCells;
        const [p, q] = [cell[i]!, cell[j]!];
        // two things sharing several cells meet in one: where their overlap begins
        if (keyOf(cellOf(Math.max(p.box.left, q.box.left)), cellOf(Math.max(p.box.top, q.box.top))) === key) pair(p, q);
      }
    }
  }
  theBig: for (let i = 0; i < big.length; i++) {
    for (const e of small) {
      if (++work > MAX_WORK) break theBig;
      pair(big[i]!, e);
    }
    for (let j = i + 1; j < big.length; j++) {
      if (++work > MAX_WORK) break theBig;
      pair(big[i]!, big[j]!);
    }
  }
  return { all: all.root, tight: tight.root };
}

/** Text in parts of at most PIECE_CHARS, cut at a space where there is one. */
function parts(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > PIECE_CHARS) {
    const space = rest.lastIndexOf(" ", PIECE_CHARS);
    let cut = space > PIECE_CHARS / 2 ? space : PIECE_CHARS;
    // never through the middle of an emoji
    if ((rest.charCodeAt(cut) & 0xfc00) === 0xdc00) cut--;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  out.push(rest.trim());
  return out.filter(Boolean);
}

/**
 * A board as search reads it. Shapes with words that touch, sit within NEAR
 * of each other, are joined by lines or share a frame are one group, read
 * a cluster at a time in rows. A group over PIECE_CHARS is cut between
 * clusters, then between shapes, and the wordiest MAX_PIECES are kept. The
 * same shapes in any order give the same pieces. `descriptions` are what's
 * in each image, by hash; `title` is the board's name, part of every key.
 */
export function chunksOf(shapes: Stored[], descriptions: ReadonlyMap<string, string>, title: string): Piece[] {
  const items: Item[] = [];
  const lines: Segment[][] = [];
  let stretches = 0;
  for (const shape of [...shapes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const found = read(shape, descriptions);
    if (!Array.isArray(found)) {
      if (found) items.push(found);
      continue;
    }
    lines.push((stretches += found.length) > MAX_SEGMENTS ? endsOf(found[0]!.a, found.at(-1)!.b) : found);
  }
  const entities: Entity[] = [
    ...items.map((item, node) => ({ node, item, box: grown(item.box, NEAR) })),
    ...lines.flatMap((segments, i) =>
      segments.map((segment) => ({
        node: items.length + i,
        segment,
        box: grown({ left: Math.min(segment.a.x, segment.b.x), top: Math.min(segment.a.y, segment.b.y), right: Math.max(segment.a.x, segment.b.x), bottom: Math.max(segment.a.y, segment.b.y) }, END_REACH),
      })),
    ),
  ];
  const { all, tight } = groupsOf(entities, items.length + lines.length);

  // group → cluster → its shapes with words
  const groups = new Map<number, Map<number, Item[]>>();
  items.forEach((item, node) => {
    if (!item.words) return;
    const clusters = groups.get(all(node)) ?? new Map<number, Item[]>();
    groups.set(all(node), clusters);
    const cluster = clusters.get(tight(node));
    if (cluster) cluster.push(item);
    else clusters.set(tight(node), [item]);
  });
  // rows top to bottom, left to right in a row; a cluster or a group sits where its first shape does
  const inRows = (a: Item, b: Item) => Math.floor(a.box.top / ROW) - Math.floor(b.box.top / ROW) || a.box.left - b.box.left || (a.id < b.id ? -1 : 1);
  const ordered = [...groups.values()]
    .map((clusters) => [...clusters.values()].map((cluster) => cluster.sort(inRows)).sort((a, b) => inRows(a[0]!, b[0]!)))
    .sort((a, b) => inRows(a[0]![0]!, b[0]![0]!));

  const pieces = new Map<string, Piece>();
  for (const group of ordered) {
    let ids: string[] = [];
    let text = "";
    const flush = () => {
      if (text) {
        const key = createHash("sha256").update(JSON.stringify([CHUNKER, title, ids, text])).digest("hex");
        pieces.set(key, { key, shapeIds: ids, text, folded: fold(text) });
      }
      ids = [];
      text = "";
    };
    for (const cluster of group) {
      const lines = cluster.map((item) => ({ id: item.id, parts: parts(item.words.normalize("NFKC").replace(/\s+/g, " ").trim()) })).filter((l) => l.parts.length);
      // a cluster that fits a piece is never split between two
      const size = lines.reduce((n, l) => n + l.parts.reduce((m, part) => m + part.length + 1, 0), -1);
      if (text && size <= PIECE_CHARS && text.length + 1 + size > PIECE_CHARS) flush();
      for (const { id, parts: [first, ...more] } of lines) {
        if (text && text.length + 1 + first!.length > PIECE_CHARS) flush();
        text = text ? `${text}\n${first}` : first!;
        ids.push(id);
        // one shape's words too long for a piece: each further part is a piece of its own, naming the shape
        for (const part of more) {
          flush();
          text = part;
          ids = [id];
        }
      }
    }
    flush();
  }
  const found = [...pieces.values()];
  if (found.length <= MAX_PIECES) return found;
  const kept = new Set([...found].sort((a, b) => b.text.length - a.text.length || (a.key < b.key ? -1 : 1)).slice(0, MAX_PIECES));
  return found.filter((piece) => kept.has(piece));
}
