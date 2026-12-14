import { z } from "zod";
import { MAX_GENERATION_SHAPES } from "@repo/backend-common/generation";
import { SHAPE_DATA } from "@repo/common/protocol";
import type { Tool, ToolCall } from "./types";
import { layoutFlow } from "./layout/flow";
import { layoutTree, treeOf } from "./layout/tree";
import { layoutSequence } from "./layout/sequence";
import { layoutNotes, type Frame } from "./layout/notes";
import { layoutCallouts } from "./layout/callouts";
import { layoutWireframe, type Device, type Leaf, type Part, type PartKind, type WireLink, type WireScreen } from "./layout/wireframe";
import { CHAR_WIDTH, clip, wrap } from "./layout/text";

// the web app's DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE and LINE_HEIGHT, so AI text looks like anyone's;
// copied because the web app depends on no @repo package, and drawTools.test.ts fails if they drift
export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const FONT_SIZE = 20;
export const LINE_HEIGHT = 1.25;
const TEXT_SIZES = { small: 16, medium: 20, large: 32 } as const;
const ARROW_GAP = 6;
// room between a label and its outline: the web app's LABEL_PAD (draw/labels.ts), which lays the words out; drawTools.test.ts checks
export const PAD = 10;
// the band along a group's top that its one-line title needs
const LABEL_ROOM = FONT_SIZE * LINE_HEIGHT + 2 * PAD;
// the web app's outlines, as parts of a shape's width: a parallelogram's slant (routing.ts) and a
// cylinder's cap (renderer.ts); copied for the same reason as the font, and drawTools.test.ts checks them
export const PARALLELOGRAM_SLANT = 0.25;
export const CYLINDER_CAP = 0.15;

/** Most shapes one drawing may hold; whole shapes past it are dropped and counted. */
export const MAX_DRAWN_SHAPES = MAX_GENERATION_SHAPES;

const Coord = z.number().min(-100_000).max(100_000);
const Size = z.number().min(10).max(5000);
const Color = z.enum(["ink", "red", "blue", "green", "amber", "purple"]);
const Point = z.object({ x: Coord, y: Coord });
const Name = z.string().min(1).max(40);
const Id = Name.describe("A short name of your choice, so connect can point at this shape");
const Label = z.string().min(1).max(60).describe("Words written in the middle of the shape");
const FLOW_KINDS = ["step", "decision", "start", "end", "input", "output", "database"] as const;
type FlowKind = (typeof FLOW_KINDS)[number];
// each kind's outline and the box it starts from, before it grows to fit its words
const FLOW_SHAPES: Record<FlowKind, { kind?: "rhombus" | "parallelogram" | "cylinder" | "circle"; w: number; h: number }> = {
  step: { w: 160, h: 70 },
  decision: { kind: "rhombus", w: 180, h: 100 },
  start: { kind: "circle", w: 80, h: 80 },
  end: { kind: "circle", w: 80, h: 80 },
  input: { kind: "parallelogram", w: 180, h: 70 },
  output: { kind: "parallelogram", w: 180, h: 70 },
  database: { kind: "cylinder", w: 140, h: 90 },
};
// a tree's boxes, and a mind map's topic, before they grow to fit their words
const TREE_BOX = { w: 120, h: 50 };
const TOPIC = { kind: "circle", w: 100, h: 100 } as const;
const PARTICIPANT = { w: 120, h: 50 };
// a mind map's main branches each take the next, with everything under them
const BRANCH_COLORS = ["blue", "green", "amber", "purple", "red"] as const;
// words past these are cut short in code: the schema's limits are loose because one call over them would lose the whole chart
const STEP_WORDS = 60;
const EDGE_WORDS = 40;
const NOTE_WORDS = 80;
const NOTE_TITLE_WORDS = 40;
// every sticky note is this wide, and at least this tall
const NOTE = { w: 180, h: 120 };
const PALETTE = new Set(["ink", "red", "blue", "green", "amber", "purple"]);
// what a colour word nearest the palette is, for a model that names a colour it doesn't have
const COLOR_WORDS: Record<string, string> = {
  yellow: "amber", orange: "amber", gold: "amber", brown: "amber",
  pink: "red", crimson: "red", magenta: "red",
  violet: "purple", lilac: "purple", lavender: "purple",
  navy: "blue", cyan: "blue", teal: "blue", sky: "blue",
  lime: "green", olive: "green", mint: "green",
  grey: "ink", gray: "ink", black: "ink", white: "ink",
};
// a group of notes with no colour of its own takes the next of these that no other group has
const NOTE_COLORS = ["amber", "blue", "green", "purple", "red"] as const;
// a wireframe's limits: past them the rest is dropped and counted
const WIRE_LIMITS = { screens: 4, parts: 20, list: 8, tabs: 5, row: 4, card: 3, nav: { phone: 5, desktop: 8 } };
// the most characters each kind of words keeps
const WIRE_WORDS: Record<PartKind | "title" | "header" | "nav" | "link label" | "item" | "line", number> = {
  heading: 80, text: 300, link: 40, button: 30, input: 40, checkbox: 60, image: 40, list: 60, card: 40, tabs: 20,
  divider: 0, avatar: 30, box: 60, title: 40, header: 40, nav: 20, "link label": 40, item: 60, line: 100,
};
// a model's names for the parts it draws, as the kinds the layout knows; a name ending in one counts too (submitButton)
const PART_WORDS: Record<string, PartKind | "row"> = {
  heading: "heading", title: "heading", headline: "heading", h1: "heading", h2: "heading", h3: "heading",
  text: "text", paragraph: "text", body: "text", label: "text", caption: "text", subtitle: "text", description: "text", copy: "text",
  link: "link", anchor: "link",
  button: "button", btn: "button", cta: "button",
  input: "input", field: "input", textfield: "input", textbox: "input", textarea: "input", password: "input", email: "input",
  search: "input", searchbar: "input", select: "input", dropdown: "input", date: "input",
  checkbox: "checkbox", check: "checkbox", toggle: "checkbox", switch: "checkbox", radio: "checkbox",
  image: "image", img: "image", photo: "image", picture: "image", banner: "image", hero: "image", map: "image", video: "image",
  chart: "image", graph: "image", illustration: "image", logo: "image",
  list: "list", menu: "list", table: "list",
  card: "card", tile: "card", panel: "card",
  tabs: "tabs", tab: "tabs", segmented: "tabs", chips: "tabs", filters: "tabs",
  divider: "divider", separator: "divider", hr: "divider", rule: "divider",
  avatar: "avatar", profile: "avatar", user: "avatar",
  row: "row", columns: "row", group: "row", grid: "row",
};

const WirePart = z.object({
  type: z.string().max(100).describe("heading, text, link, button, input, checkbox, image, list, card, tabs, divider, avatar or row"),
  text: z
    .string()
    .max(1000)
    .optional()
    .describe("Its words: a heading's or a button's, what an input asks for, what an image shows, a card's title, a person's name"),
  items: z.array(z.string().max(500)).max(100).optional().describe("A list's rows, a card's lines or the tabs' names"),
  primary: z.boolean().optional().describe("true for the screen's main button"),
});

export const DRAW_TOOLS: Tool[] = [
  {
    name: "add_rect",
    description: "Draw a box. x,y is its top-left corner. kind draws a different outline in the same box.",
    schema: z.object({
      id: Id.optional(),
      x: Coord,
      y: Coord,
      width: Size,
      height: Size,
      color: Color,
      kind: z.enum(["rectangle", "rhombus", "parallelogram", "triangle", "cylinder"]).optional(),
      label: Label.optional(),
    }),
  },
  {
    name: "add_circle",
    description: "Draw a circle. x,y is its centre.",
    schema: z.object({ id: Id.optional(), x: Coord, y: Coord, radius: z.number().min(5).max(2500), color: Color, label: Label.optional() }),
  },
  {
    name: "add_text",
    description: "Write free text such as a title or a note. x,y is its top-left corner.",
    schema: z.object({ x: Coord, y: Coord, text: z.string().min(1).max(200), color: Color, size: z.enum(["small", "medium", "large"]).optional() }),
  },
  {
    name: "connect",
    description: "Draw an arrow from one shape to another, using the ids you gave them. It runs from edge to edge.",
    schema: z.object({
      from: Name,
      to: Name,
      color: Color,
      label: z.string().min(1).max(40).describe("A word or two written beside the arrow, such as Yes or No").optional(),
    }),
  },
  {
    name: "add_arrow",
    description: "Draw a straight arrow from one point to another.",
    schema: z.object({ from: Point, to: Point, color: Color }),
  },
  {
    name: "flowchart",
    description: "Draw a whole flowchart in one call: its steps and the arrows between them. The app sizes, places and routes everything.",
    schema: z.object({
      direction: z.enum(["down", "right"]).optional().describe("The way the flow runs; down unless the user asks otherwise"),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so edges can point at this step"),
            label: z.string().min(1).max(200).describe("A few words written inside it"),
            kind: z.enum(FLOW_KINDS).optional().describe("step unless it is one of the others"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(200),
      edges: z
        .array(
          z.object({
            from: z.string().min(1).max(100),
            to: z.string().min(1).max(100),
            label: z.string().min(1).max(100).optional().describe("A word or two beside the arrow, such as Yes or No"),
          })
        )
        .max(400)
        .optional(),
    }),
  },
  {
    name: "tree",
    description: "Draw a whole org chart or mind map in one call: each node and the node it hangs from. The app sizes, places and joins everything.",
    schema: z.object({
      style: z.enum(["org", "mind"]).describe("org for an org chart or any hierarchy drawn top-down; mind for a mind map around one topic"),
      nodes: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so other nodes can name this one as their parent"),
            label: z.string().min(1).max(200).describe("A few words written inside it"),
            parent: z.string().min(1).max(100).optional().describe("The id of the node it hangs from; left out only for the top node, or a mind map's topic"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(200),
    }),
  },
  {
    name: "sequence",
    description: "Draw a whole sequence diagram in one call: who takes part, left to right, and the messages between them in order. The app sizes, places and draws everything.",
    schema: z.object({
      participants: z
        .array(
          z.object({
            id: z.string().min(1).max(100).describe("A short name of your choice, so messages can name this participant"),
            label: z.string().min(1).max(200).describe("Its name, written in its box"),
            color: Color.optional(),
          })
        )
        .min(1)
        .max(100),
      messages: z
        .array(
          z.object({
            from: z.string().min(1).max(100),
            to: z.string().min(1).max(100).describe("The same as from for a message to itself"),
            label: z.string().min(1).max(200).optional().describe("A few words written above the arrow"),
            reply: z.boolean().optional().describe("true for a reply or return, drawn dashed"),
          })
        )
        .max(400)
        .optional(),
    }),
  },
  {
    name: "wireframe",
    description: "Draw the screens asked for as a wireframe in one call, and only those: one screen with no links when one is named, such as a dashboard or a login page. Each screen's parts from top to bottom, and arrows between screens. The app sizes and places everything.",
    schema: z.object({
      device: z.string().max(100).optional().describe("phone, or desktop for a website, web app or anything on a computer"),
      screens: z
        .array(
          z.object({
            id: z.string().max(100).optional().describe("A short name of your choice, so links can point at this screen"),
            title: z.string().max(300).optional().describe("The screen's name, such as Log in"),
            header: z.string().max(300).optional().describe("The words in the bar along its top, such as the app's name"),
            nav: z.array(z.string().max(100)).max(50).optional().describe("The app's main sections: a tab bar along the bottom of a phone, a sidebar on a desktop. Naming a section here doesn't draw it"),
            body: z.array(WirePart.extend({ parts: z.array(WirePart).max(50).optional().describe("A row's parts, side by side") })).max(200).optional(),
          })
        )
        .min(1)
        .max(50)
        .describe("Only the screens the request names or clearly needs: one for a dashboard or a login page"),
      links: z
        .array(
          z.object({
            from: z.string().max(300).describe("A screen's id"),
            to: z.string().max(300),
            label: z.string().max(300).optional().describe("What takes you there, such as Sign in"),
          })
        )
        .max(100)
        .optional(),
    }),
  },
  {
    name: "sticky_notes",
    description: "Put up sticky notes in one call, such as ideas, risks or questions, grouped by theme. The app sizes, colours and places them.",
    schema: z.object({
      groups: z
        .array(
          z.object({
            title: z.string().max(300).optional().describe("The theme in a word or two; left out when there is only one group"),
            color: z.string().max(100).optional().describe("ink, blue, green, amber, red or purple"),
            notes: z.array(z.string().max(1000)).max(200).describe("One short idea per note"),
          })
        )
        .min(1)
        .max(100),
    }),
  },
];

/** Brainstorm's one tool: it can only put up notes, whatever the board it reads says. */
export const NOTE_TOOLS = DRAW_TOOLS.filter((t) => t.name === "sticky_notes");

export type NewShape = { type: string; data: Record<string, unknown> };
type Outline = "box" | "diamond" | "slant" | "circle";
type Placed = { cx: number; cy: number; hw: number; hh: number; outline: Outline };
/** A shape once its label fits, and its half-size as drawn; a group (a plain box drawn around others) keeps `band` along its top for its label. */
type Box = Placed & { drawn: { hw: number; hh: number }; group?: { band: number } };
type Point = { x: number; y: number };

const round = (n: number) => Math.round(n);
// whole pixels, as the browser stores shapes: the ticket binds how each shape looks, so it must be sent as it will be kept
const rounded = (v: unknown): unknown =>
  typeof v === "number"
    ? round(v)
    : Array.isArray(v)
      ? v.map(rounded)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rounded(x)]))
        : v;

const textWidth = (text: string, fontSize = FONT_SIZE) => text.length * fontSize * CHAR_WIDTH;
/** A label's words: its widest line, and a line's height for each, since the browser keeps line breaks (draw/labels.ts). */
function wordsOf(label: string): { w: number; h: number } {
  const lines = label.split("\n");
  return { w: Math.max(...lines.map((line) => textWidth(line))), h: lines.length * FONT_SIZE * LINE_HEIGHT };
}

function labelText(cx: number, cy: number, text: string): NewShape {
  const { w, h } = wordsOf(text);
  return {
    type: "text",
    data: { x: round(cx - w / 2), y: round(cy - h / 2), text, fontSize: FONT_SIZE, fontFamily: FONT, color: "ink" },
  };
}

/** The box a shape needs for its label to sit inside its outline; never smaller than the model drew it. */
function fitted(kind: string | undefined, w: number, h: number, label: string | undefined): { w: number; h: number } {
  if (label === undefined) return { w, h };
  const words = wordsOf(label);
  const tw = words.w + 2 * PAD;
  const th = words.h + 2 * PAD;
  // a rhombus narrows away from its middle, so it grows both ways, keeping its shape
  const grown = (k: number) => (k > 1 ? { w: w * k, h: h * k } : { w, h });
  if (kind === "rhombus") return grown(tw / w + th / h);
  // a triangle's label sits at its centroid, where it is two thirds as wide as its base
  if (kind === "triangle") return grown(Math.max((1.5 * tw) / w + (0.75 * th) / h, (1.5 * th) / h));
  const height = Math.max(h, th);
  // the slanted sides come in furthest at the label's top and bottom corners
  if (kind === "parallelogram") return { w: Math.max(w, tw / (1 - PARALLELOGRAM_SLANT * (1 + words.h / height))), h: height };
  // a cylinder's label sits on its front, below the top cap's rim
  if (kind === "cylinder") return { w: Math.max(w, tw), h: Math.max(h, th + 2 * CYLINDER_CAP * Math.max(w, tw)) };
  return { w: Math.max(w, tw), h: height };
}

/** A shape moved, in whole pixels. */
function moved({ type, data }: NewShape, dx: number, dy: number): NewShape {
  const d = data as any;
  if (type === "circle") return { type, data: { ...d, centerX: round(d.centerX + dx), centerY: round(d.centerY + dy) } };
  return { type, data: { ...d, x: round(d.x + dx), y: round(d.y + dy) } };
}

/** b was drawn inside a. */
const holds = (a: Box, b: Box) =>
  a !== b && Math.abs(a.cx - b.cx) + b.drawn.hw <= a.drawn.hw && Math.abs(a.cy - b.cy) + b.drawn.hh <= a.drawn.hh;

/**
 * How far whatever is at a position moves along one axis, so the gaps and
 * group margins the model drew survive shapes growing. Never less further
 * along, so rows and columns stay lined up.
 */
function stretch(boxes: Box[], axis: "x" | "y", labelled: { from: Box; to: Box; label: string }[]): (at: number) => number {
  const along = axis === "x";
  const c = (b: Box) => (along ? b.cx : b.cy);
  const half = (b: Box) => (along ? b.hw : b.hh);
  const drawn = (b: Box) => (along ? b.drawn.hw : b.drawn.hh);
  const grow = (b: Box) => half(b) - drawn(b);
  const start = (b: Box) => (b.group ? c(b) - half(b) : c(b));
  const end = (b: Box) => (b.group ? c(b) + half(b) : c(b));
  // grown, they overlap on the other axis, so along this one they would collide
  const level = (a: Box, b: Box) => (along ? Math.abs(a.cy - b.cy) < a.hh + b.hh : Math.abs(a.cx - b.cx) < a.hw + b.hw);

  // `to` must move at least `by` further than `from`
  const needs = new Map<number, { from: number; by: number }[]>();
  const need = (from: number, to: number, by: number) => {
    if (by <= 0 || to <= from) return;
    if (needs.has(to)) needs.get(to)!.push({ from, by });
    else needs.set(to, [{ from, by }]);
  };
  for (const a of boxes) {
    for (const b of boxes) {
      if (c(b) - drawn(b) >= c(a) + drawn(a) && level(a, b)) need(end(a), start(b), grow(a) + grow(b));
      if (a.group && holds(a, b)) {
        const margin = c(b) - drawn(b) - (c(a) - drawn(a));
        need(start(a), start(b), Math.max(0, (along ? 0 : a.group.band) - margin) + grow(b) - grow(a));
        need(end(b), end(a), grow(b) - grow(a));
      }
    }
  }
  // an arrow's words need room between its two shapes: their width across a row, their height down a column
  for (const { from, to, label } of labelled) {
    const [a, b] = c(from) <= c(to) ? [from, to] : [to, from];
    const gap = c(b) - drawn(b) - (c(a) + drawn(a));
    const words = wordsOf(label);
    const room = (along ? words.w : words.h) + 2 * PAD;
    if (gap >= 0 && level(a, b)) need(end(a), start(b), grow(a) + grow(b) + room - gap);
  }
  const points = [...new Set(boxes.flatMap((b) => [start(b), end(b)]))].sort((p, q) => p - q);
  const shift = new Map<number, number>();
  let last = 0;
  for (const p of points) {
    for (const n of needs.get(p) ?? []) last = Math.max(last, shift.get(n.from)! + n.by);
    shift.set(p, last);
  }
  return (at) => {
    let moved = 0;
    for (const p of points) {
      if (p > at) break;
      moved = shift.get(p)!;
    }
    return moved;
  };
}

/** The corners of an outline that has them, clockwise from the top left. */
function cornersOf({ cx, cy, hw, hh, outline }: Placed): [number, number][] {
  if (outline === "diamond") return [[cx, cy - hh], [cx + hw, cy], [cx, cy + hh], [cx - hw, cy]];
  // a parallelogram's sides lean right going up
  const s = outline === "slant" ? 2 * hw * PARALLELOGRAM_SLANT : 0;
  return [[cx - hw + s, cy - hh], [cx + hw, cy - hh], [cx + hw - s, cy + hh], [cx - hw, cy + hh]];
}

/** How far along the line from p, a point inside a shape (0), toward p + (dx, dy) (1) its outline is crossed. */
function exitAt(at: Placed, dx: number, dy: number, p: Point = { x: at.cx, y: at.cy }): number {
  const [ox, oy] = [p.x - at.cx, p.y - at.cy];
  if (at.outline === "circle") {
    // where |o + t d| is the radius
    const [a, b, c] = [dx * dx + dy * dy, ox * dx + oy * dy, ox * ox + oy * oy - at.hw * at.hw];
    return (-b + Math.sqrt(b * b - a * c)) / a;
  }
  const corners = cornersOf(at);
  let t = Infinity;
  corners.forEach(([ax, ay], i) => {
    const [bx, by] = corners[(i + 1) % corners.length]!;
    // where p + t d meets the side a + u (b - a), 0 <= u <= 1
    const [ex, ey] = [bx - ax, by - ay];
    const cross = dx * ey - dy * ex;
    if (cross === 0) return;
    const along = ((ax - p.x) * ey - (ay - p.y) * ex) / cross;
    const u = ((ax - p.x) * dy - (ay - p.y) * dx) / cross;
    if (along > 0 && u >= 0 && u <= 1) t = Math.min(t, along);
  });
  return t;
}

function connector(from: Placed, to: Placed, color: string): NewShape | null {
  const dx = to.cx - from.cx;
  const dy = to.cy - from.cy;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const gap = ARROW_GAP / length;
  const start = exitAt(from, dx, dy) + gap;
  const end = 1 - exitAt(to, -dx, -dy) - gap;
  // the shapes overlap: there is no gap between them for an arrow to cross
  if (end <= start) return null;
  const at = (t: number) => ({ x: round(from.cx + dx * t), y: round(from.cy + dy * t) });
  return { type: "arrow", data: { points: [at(start), at(end)], color } };
}

/** An arrow's words beside its middle: above it if it runs across, right of it if it runs down, clear of its head. */
function arrowLabel({ data }: NewShape, text: string): NewShape {
  const [p, q] = data.points as [Point, Point];
  // an arrow under a pixel long rounds to a point
  const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  let nx = (p.y - q.y) / length;
  let ny = (q.x - p.x) / length;
  if (Math.abs(ny) >= Math.abs(nx) ? ny > 0 : nx < 0) [nx, ny] = [-nx, -ny];
  const { w, h } = wordsOf(text);
  const away = (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + PAD;
  return labelText((p.x + q.x) / 2 + nx * away, (p.y + q.y) / 2 + ny * away, text);
}

/**
 * Draw's stop rule: every shape given an id has an arrow, so nothing is left
 * to connect. A model that drew its boxes and is waiting to connect them gets
 * another round; one that did it all at once costs only the one.
 */
export function allConnected(calls: ToolCall[]): boolean {
  // a diagram is whole in one call
  if (calls.some((c) => Object.hasOwn(DIAGRAMS, c.name))) return true;
  const named = new Set<unknown>();
  const joined = new Set<unknown>();
  for (const { name, args } of calls) {
    const a = (args ?? {}) as Record<string, unknown>;
    if (name === "connect") joined.add(a.from).add(a.to);
    else if (a.id !== undefined) named.add(a.id);
  }
  return [...named].every((id) => joined.has(id));
}

const isStorable = (shape: NewShape) => SHAPE_DATA[shape.type as keyof typeof SHAPE_DATA]?.safeParse(shape.data).success === true;

/** How many units, in order, fit in one drawing with the joins each completes; each number counts the shapes it makes. */
function fits(units: number[], joins: number[][]): number {
  let used = 0;
  for (let i = 0; i < units.length; i++) {
    used += units[i]! + joins[i]!.reduce((sum, n) => sum + n, 0);
    if (used > MAX_DRAWN_SHAPES) return i;
  }
  return units.length;
}

/** At most `max` characters, counted so an emoji is never split, with an ellipsis if cut. */
function short(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join("") + "…";
}

const even = (n: number) => 2 * Math.ceil(n / 2);

/** The diameter a circle needs for its words to sit inside it. */
function circleFor(label: string): number {
  const words = wordsOf(label);
  return Math.hypot(words.w + 2 * PAD, words.h + 2 * PAD);
}

/** A laid-out shape's size: its look's box, grown until its words fit, even so its centre lands on a whole pixel. */
function sized(look: { kind?: string; w: number; h: number }, label: string): { w: number; h: number } {
  if (look.kind === "circle") {
    const d = even(Math.max(look.w, circleFor(label)));
    return { w: d, h: d };
  }
  const fit = fitted(look.kind, look.w, look.h, label);
  return { w: even(fit.w), h: even(fit.h) };
}

/** A laid-out arrow or line, which starts and ends inside its shapes, cut back to `gap` short of each outline. */
function clipped(route: Point[], from: Placed, to: Placed, gap = ARROW_GAP): Point[] {
  const cut = (p: Point, q: Point, at: Placed) => {
    const [dx, dy] = [q.x - p.x, q.y - p.y];
    const t = exitAt(at, dx, dy, p) + gap / Math.hypot(dx, dy);
    return { x: round(p.x + dx * t), y: round(p.y + dy * t) };
  };
  const points = [...route];
  points[0] = cut(route[0]!, route[1]!, from);
  points[points.length - 1] = cut(route.at(-1)!, points.at(-2)!, to);
  return points;
}

type Flowchart = {
  direction?: "down" | "right";
  nodes: { id: string; label: string; kind?: FlowKind; color?: string }[];
  edges?: { from: string; to: string; label?: string }[];
};

/**
 * A flowchart call → its shapes. Each step is sized for its words,
 * layout/flow.ts places the steps and routes the arrows, and each arrow is
 * cut back to the outlines it joins. A repeated id, an edge to an unknown
 * step, from a step to itself or repeating another draws nothing and is
 * counted, as are whole steps past MAX_DRAWN_SHAPES with their edges.
 */
function flowchartShapes({ direction = "down", nodes, edges = [] }: Flowchart): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const index = new Map<string, number>();
  const steps: Flowchart["nodes"] = [];
  for (const n of nodes) {
    if (index.has(n.id)) dropped++;
    else index.set(n.id, steps.push(n) - 1);
  }
  // each edge waits for the later of its two steps, like a connect
  const links: { from: string; to: string; label?: string; at: number }[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    const [a, b] = [index.get(e.from), index.get(e.to)];
    const key = JSON.stringify([e.from, e.to]);
    if (a === undefined || b === undefined || a === b || seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    links.push({ from: e.from, to: e.to, ...(e.label !== undefined && { label: short(e.label, EDGE_WORDS) }), at: Math.max(a, b) });
  }
  const costs: number[][] = steps.map(() => []);
  for (const e of links) costs[e.at]!.push(e.label === undefined ? 1 : 2);
  const kept = fits(steps.map(() => 1), costs);
  const shown = links.filter((e) => e.at < kept);
  dropped += steps.length - kept + links.length - shown.length;

  const placed = steps.slice(0, kept).map((n) => {
    const kind = n.kind ?? "step";
    const label = short(n.label, STEP_WORDS);
    return { ...n, kind, label, ...sized(FLOW_SHAPES[kind], label) };
  });
  const out = layoutFlow(
    placed.map((n) => ({ id: n.id, width: n.w, height: n.h })),
    shown.map((e) => {
      const words = e.label === undefined ? undefined : wordsOf(e.label);
      return { from: e.from, to: e.to, ...(words && { label: { width: words.w, height: words.h } }) };
    }),
    direction
  );

  const at = new Map<string, Placed>();
  const shapes: NewShape[] = placed.map((n) => {
    const { x: cx, y: cy } = out.centres.get(n.id)!;
    const { kind } = FLOW_SHAPES[n.kind];
    const color = n.color ?? "ink";
    at.set(n.id, { cx, cy, hw: n.w / 2, hh: n.h / 2, outline: kind === "circle" ? "circle" : kind === "rhombus" ? "diamond" : kind === "parallelogram" ? "slant" : "box" });
    if (kind === "circle") return { type: "circle", data: { centerX: cx, centerY: cy, radius: n.w / 2, color, label: n.label } };
    return { type: "rect", data: { x: cx - n.w / 2, y: cy - n.h / 2, width: n.w, height: n.h, color, ...(kind && { kind }), label: n.label } };
  });
  const arrows = shown.flatMap((e, i): NewShape[] => {
    const arrow = { type: "arrow", data: { points: clipped(out.routes[i]!, at.get(e.from)!, at.get(e.to)!), color: "ink" } };
    const words = out.labels[i];
    return words && e.label !== undefined ? [arrow, labelText(words.x, words.y, e.label)] : [arrow];
  });
  const drawn = [...shapes, ...arrows];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

type Tree = { style: "org" | "mind"; nodes: { id: string; label: string; parent?: string; color?: string }[] };

/**
 * A tree call → its shapes. treeOf makes one tree of whatever was sent, so
 * only a repeated id is dropped; past MAX_DRAWN_SHAPES the deepest nodes go
 * first, each with its line, so what is kept still hangs together.
 * layout/tree.ts places the boxes and runs each line, which is cut to meet
 * the outlines it joins. A mind map's topic is a circle and each main branch
 * takes a colour; the lines out of the topic share one stem, so they stay ink.
 */
function treeShapes({ style, nodes }: Tree): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const ids = new Set<string>();
  const unique: Tree["nodes"] = [];
  for (const n of nodes) {
    if (ids.has(n.id)) dropped++;
    else ids.add(n.id), unique.push(n);
  }
  const { order, parent } = treeOf(unique);
  // breadth first, so each node comes after its parent, with the line up to it
  const kept = fits(order.map(() => 1), order.map((i) => (parent[i] === null ? [] : [1])));
  dropped += order.length - kept;
  const mind = style === "mind";
  const index = new Map(order.slice(0, kept).map((i, k) => [i, k]));
  const placed = order.slice(0, kept).map((i, k) => {
    const n = unique[i]!;
    const label = short(n.label, STEP_WORDS);
    const up = parent[i] === null ? null : index.get(parent[i]!)!;
    return { ...n, label, up, ...sized(mind && k === 0 ? TOPIC : TREE_BOX, label) };
  });
  // which main branch each node is on, -1 for the root
  const branch: number[] = [];
  let mains = 0;
  for (const n of placed) branch.push(n.up === null ? -1 : n.up === 0 ? mains++ : branch[n.up]!);
  const out = layoutTree(placed.map((n) => ({ id: n.id, width: n.w, height: n.h })), placed.map((n) => n.up), style);

  const ink = (k: number) => (mind && branch[k]! >= 0 ? BRANCH_COLORS[branch[k]! % BRANCH_COLORS.length]! : "ink");
  const at: Placed[] = [];
  const boxes: NewShape[] = placed.map((n, k) => {
    const { x: cx, y: cy } = out.centres.get(n.id)!;
    const circle = mind && k === 0;
    at.push({ cx, cy, hw: n.w / 2, hh: n.h / 2, outline: circle ? "circle" : "box" });
    const color = n.color ?? ink(k);
    if (circle) return { type: "circle", data: { centerX: cx, centerY: cy, radius: n.w / 2, color, label: n.label } };
    return { type: "rect", data: { x: cx - n.w / 2, y: cy - n.h / 2, width: n.w, height: n.h, color, label: n.label } };
  });
  const lines = placed.flatMap((n, k): NewShape[] =>
    n.up === null ? [] : [{ type: "line", data: { points: clipped(out.routes[k]!, at[n.up]!, at[k]!, 0), color: n.up === 0 ? "ink" : ink(k) } }]
  );
  const drawn = [...boxes, ...lines];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

type Sequence = {
  participants: { id: string; label: string; color?: string }[];
  messages?: { from: string; to: string; label?: string; reply?: boolean }[];
};

/**
 * A sequence call → its shapes: each participant a box with a dashed
 * lifeline under it, each message an arrow (dashed for a reply) with its
 * words above it, as layout/sequence.ts places them. A repeated participant
 * or a message naming an unknown one draws nothing and is counted, as is
 * whatever is past MAX_DRAWN_SHAPES: every participant first, then the
 * messages in order.
 */
function sequenceShapes({ participants, messages = [] }: Sequence): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  const index = new Map<string, number>();
  const people: Sequence["participants"] = [];
  for (const p of participants) {
    if (index.has(p.id)) dropped++;
    else index.set(p.id, people.push(p) - 1);
  }
  const said = messages.filter((m) => index.has(m.from) && index.has(m.to));
  dropped += messages.length - said.length;
  const units = [...people.map(() => 2), ...said.map((m) => (m.label === undefined ? 1 : 2))];
  const kept = fits(units, units.map(() => []));
  const shown = { people: people.slice(0, kept), said: said.slice(0, Math.max(0, kept - people.length)) };
  dropped += people.length - shown.people.length + said.length - shown.said.length;

  const boxes = shown.people.map((p) => {
    const label = short(p.label, STEP_WORDS);
    return { ...p, label, ...sized(PARTICIPANT, label) };
  });
  const words = shown.said.map((m) => (m.label === undefined ? undefined : short(m.label, EDGE_WORDS)));
  const out = layoutSequence(
    boxes.map((b) => ({ width: b.w, height: b.h })),
    shown.said.map((m, k) => {
      const size = words[k] === undefined ? { w: 0, h: FONT_SIZE * LINE_HEIGHT } : wordsOf(words[k]!);
      return { from: index.get(m.from)!, to: index.get(m.to)!, words: { width: size.w, height: size.h } };
    })
  );
  const drawn: NewShape[] = [
    ...boxes.map((b, i): NewShape => ({
      type: "rect",
      data: { x: out.boxes[i]!.x - b.w / 2, y: 0, width: b.w, height: out.height, color: b.color ?? "ink", label: b.label },
    })),
    ...out.boxes.map((c): NewShape => ({
      type: "line",
      data: { points: [{ x: c.x, y: out.height }, { x: c.x, y: out.bottom }], color: "ink", dashed: true },
    })),
    ...shown.said.flatMap((m, k): NewShape[] => {
      const arrow = { type: "arrow", data: { points: out.arrows[k]!, color: "ink", ...(m.reply && { dashed: true }) } };
      return words[k] === undefined ? [arrow] : [arrow, labelText(out.words[k]!.x, out.words[k]!.y, words[k]!)];
    }),
  ];
  const storable = drawn.filter(isStorable);
  return { shapes: storable, dropped: dropped + drawn.length - storable.length };
}

/**
 * Each group's colour: a palette name as given, a colour word as the nearest
 * one (light blue is blue, yellow is amber), anything else - a hex, a typo,
 * nothing - the next of NOTE_COLORS that no group has yet.
 */
export function noteColors(asked: (string | undefined)[]): string[] {
  const named = asked.map((c) => {
    for (const word of (c ?? "").toLowerCase().split(/[^a-z]+/)) {
      if (PALETTE.has(word)) return word;
      if (Object.hasOwn(COLOR_WORDS, word)) return COLOR_WORDS[word]!;
    }
    return null;
  });
  const free = NOTE_COLORS.filter((c) => !named.includes(c));
  const turn = free.length ? free : NOTE_COLORS;
  let next = 0;
  return named.map((c) => c ?? turn[next++ % turn.length]!);
}

type Notes = { groups: { title?: string; color?: string; notes: string[] }[] };

/**
 * A sticky_notes call → its shapes: each group a frame in its colour with
 * its title along the top, its notes tinted in the same colour inside it,
 * as layout/notes.ts places them. Every note is the same size, tall enough
 * for the longest. An empty note or group draws nothing and is counted;
 * past MAX_DRAWN_SHAPES whole notes are kept in order, each group's frame
 * and title before its first note.
 */
function notesShapes({ groups }: Notes): { shapes: NewShape[]; dropped: number } {
  let dropped = 0;
  let room = MAX_DRAWN_SHAPES;
  const kept: { title?: string; color: string; notes: string[] }[] = [];
  const colors = noteColors(groups.map((g) => g.color));
  groups.forEach((g, i) => {
    const notes = g.notes.map((n) => n.trim()).filter(Boolean).map((n) => clip(n, NOTE_WORDS));
    dropped += g.notes.length - notes.length;
    const title = g.title?.trim() ? clip(g.title.trim().replace(/\s+/g, " "), NOTE_TITLE_WORDS) : undefined;
    const fit = Math.min(notes.length, room - (title ? 2 : 1));
    if (fit < 1) {
      dropped += notes.length || 1;
      return;
    }
    dropped += notes.length - fit;
    room -= (title ? 2 : 1) + fit;
    kept.push({ title, color: colors[i]!, notes: notes.slice(0, fit) });
  });

  // the browser wraps a note's words within its padding; a tenth to spare, as text runs wider than estimated
  const inner = (NOTE.w - 2 * PAD) * 0.9;
  const lines = Math.max(1, ...kept.flatMap((g) => g.notes.map((n) => wrap(n, inner, FONT_SIZE).length)));
  const note = { width: NOTE.w, height: even(Math.max(NOTE.h, lines * FONT_SIZE * LINE_HEIGHT + 2 * PAD)) };
  const out = layoutNotes(
    kept.map((g) => ({ count: g.notes.length, ...(g.title !== undefined && { title: { width: textWidth(g.title), height: FONT_SIZE * LINE_HEIGHT } }) })),
    note
  );
  const drawn = kept.flatMap((g, i): NewShape[] => {
    const frame = out.frames[i]!;
    const title = out.titles[i];
    return [
      { type: "rect", data: { ...frame, color: g.color, fill: "none" } },
      ...(title && g.title !== undefined ? [labelText(title.x, title.y, g.title)] : []),
      ...g.notes.map((label, k): NewShape => ({ type: "rect", data: { ...out.notes[i]![k]!, ...note, color: g.color, fill: "solid", label } })),
    ];
  });
  const shapes = drawn.map((shape) => rounded(shape) as NewShape).filter(isStorable);
  return { shapes, dropped: dropped + drawn.length - shapes.length };
}

/**
 * Labels for an image's parts: red tinted boxes holding the words, beside
 * the image, and a red arrow from each to its part, as layout/callouts.ts
 * places them. Every label is the same size, tall enough
 * for the longest. `box` is the image on the board; each part's box is
 * fractions of it. `taken` is whatever else is near it, which the labels
 * keep off.
 */
export function annotateShapes(box: Frame, parts: { label: string; box: [number, number, number, number] }[], taken: Frame[] = []): NewShape[] {
  const inner = (NOTE.w - 2 * PAD) * 0.9;
  const lines = Math.max(1, ...parts.map((p) => wrap(p.label, inner, FONT_SIZE).length));
  const label = { width: NOTE.w, height: even(lines * FONT_SIZE * LINE_HEIGHT + 2 * PAD) };
  const targets = parts.map(({ box: [l, t, r, b] }) => ({ x: box.x + l * box.width, y: box.y + t * box.height, width: (r - l) * box.width, height: (b - t) * box.height }));
  const out = layoutCallouts(box, targets, label, taken);
  const drawn = parts.flatMap((p, i): NewShape[] => [
    { type: "rect", data: { ...out.labels[i]!, ...label, color: "red", fill: "solid", label: p.label } },
    { type: "arrow", data: { points: out.arrows[i]!, color: "red" } },
  ]);
  return drawn.map((shape) => rounded(shape) as NewShape).filter(isStorable);
}

type WireArgs = {
  device?: string;
  screens: { id?: string; title?: string; header?: string; nav?: string[]; body?: (WirePartArgs & { parts?: WirePartArgs[] })[] }[];
  links?: { from: string; to: string; label?: string }[];
};
type WirePartArgs = { type: string; text?: string; items?: string[]; primary?: boolean };

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** What kind of part a model's name for it means: a name the layout knows, or one ending in such a name; anything else is a plain box. */
export function partKind(type: string): PartKind | "row" {
  const name = type.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (Object.hasOwn(PART_WORDS, name)) return PART_WORDS[name]!;
  const end = Object.keys(PART_WORDS)
    .filter((k) => k.length >= 4 && name.endsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return end ? PART_WORDS[end]! : "box";
}

/**
 * A part as the model sent it → one the layout can place, its words cut to
 * their limits, or null if there's nothing to draw. `count` hears how many
 * pieces (rows, tabs, lines) were cut.
 */
function wirePart(p: WirePartArgs, device: Device, count: (n: number) => void): Leaf | null {
  const kind = partKind(p.type);
  if (kind === "row") return null;
  const own = p.text?.trim().replace(/\s+/g, " ") ?? "";
  const listed = (p.items ?? []).map((i) => i.trim().replace(/\s+/g, " ")).filter(Boolean);
  // Gemini sends an input's words, or a card's title, as the first item
  const lent = !own && kind !== "list" && kind !== "tabs";
  const text = lent ? (listed[0] ?? "") : own;
  const items = lent ? listed.slice(1) : listed;
  const keep = (most: number, length: number) => {
    const kept = items.slice(0, most).map((i) => clip(i, length));
    count(items.length - kept.length);
    return kept;
  };
  const word = p.type.trim().toLowerCase().replace(/[^a-z ]/g, "");
  const said = (fallback: string) => clip(text || fallback, WIRE_WORDS[kind]);
  const leaf = (t: string, its: string[] = []): Leaf => ({ kind, text: t, items: its, primary: p.primary === true || /primary|cta/i.test(p.type) });
  switch (kind) {
    case "heading":
    case "text":
    case "link":
      return text ? leaf(said("")) : null;
    case "list": {
      const rows = keep(WIRE_LIMITS.list, WIRE_WORDS.item);
      return rows.length ? leaf("", rows) : null;
    }
    case "tabs": {
      const tabs = keep(WIRE_LIMITS.tabs, WIRE_WORDS.tabs);
      return tabs.length ? leaf("", tabs) : null;
    }
    case "card":
      return leaf(said("Card"), keep(WIRE_LIMITS.card, WIRE_WORDS.line));
    case "divider":
      return leaf("");
    case "button":
      return leaf(said("Button"));
    case "checkbox":
      return leaf(said("Option"));
    case "avatar":
      return leaf(said("Name"));
    // an input or image says what it is when the model didn't: Password, Map
    case "input":
      return leaf(said(word && word !== "input" ? capital(word) : "Input"));
    case "image":
      return leaf(said(word && word !== "image" ? capital(word) : "Image"));
    default:
      return leaf(said(word ? capital(word) : "Box"));
  }
}

/**
 * A wireframe call → its shapes, as layout/wireframe.ts places them: each
 * screen a frame with its parts inside, links as arrows between frames,
 * their words above. Every part's type is mapped (partKind) and its words
 * cut short; whatever is past WIRE_LIMITS, a part with nothing to draw, and
 * a link to an unknown screen, to itself or repeating another draw nothing
 * and are counted. Past MAX_DRAWN_SHAPES whole screens are kept in order,
 * each with the links it completes, except that a first screen too big on
 * its own loses its last parts instead.
 */
function wireframeShapes({ device: asked, screens, links = [] }: WireArgs): { shapes: NewShape[]; dropped: number } {
  const device: Device = /desk|web|site|laptop|computer|browser|tablet|\bpc\b|mac/i.test(asked ?? "") ? "desktop" : "phone";
  let dropped = Math.max(0, screens.length - WIRE_LIMITS.screens);
  const count = (n: number) => void (dropped += n);
  const kept = screens.slice(0, WIRE_LIMITS.screens);
  const laid: WireScreen[] = kept.map((s, i) => {
    const body: Part[] = [];
    for (const p of s.body ?? []) {
      if (body.length === WIRE_LIMITS.parts) {
        dropped++;
        continue;
      }
      if (partKind(p.type) === "row") {
        const parts = (p.parts ?? []).map((q) => wirePart(q, device, count)).filter((q): q is Leaf => q !== null);
        dropped += (p.parts?.length ?? 0) - parts.length;
        dropped += Math.max(0, parts.length - WIRE_LIMITS.row);
        if (parts.length) body.push({ kind: "row", parts: parts.slice(0, WIRE_LIMITS.row) });
        else dropped++;
        continue;
      }
      const part = wirePart(p, device, count);
      if (part) body.push(part);
      else dropped++;
    }
    const nav = (s.nav ?? []).map((n) => n.trim()).filter(Boolean);
    const navKept = nav.slice(0, WIRE_LIMITS.nav[device]).map((n) => clip(n, WIRE_WORDS.nav));
    dropped += (s.nav?.length ?? 0) - navKept.length;
    const header = s.header?.trim() ? clip(s.header.trim(), WIRE_WORDS.header) : undefined;
    return { title: clip(s.title?.trim() || `Screen ${i + 1}`, WIRE_WORDS.title), ...(header !== undefined && { header }), nav: navKept, body };
  });

  // links name screens by id, or else by title
  const find = (name: string) => {
    const key = name.trim().toLowerCase();
    const byId = kept.findIndex((s) => s.id?.trim().toLowerCase() === key);
    return byId >= 0 ? byId : kept.findIndex((s) => s.title?.trim().toLowerCase() === key);
  };
  const seen = new Set<string>();
  const joins: WireLink[] = [];
  for (const l of links) {
    const [from, to] = [find(l.from), find(l.to)];
    const key = `${from}>${to}`;
    if (from < 0 || to < 0 || from === to || seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    joins.push({ from, to, ...(l.label?.trim() && { label: clip(l.label.trim(), WIRE_WORDS["link label"]) }) });
  }

  let out = layoutWireframe(device, laid, joins);
  // a first screen too big to draw on its own loses its last parts, so something is always drawn
  while (out.screens[0]!.length > MAX_DRAWN_SHAPES && laid[0]!.body.length > 0) {
    laid[0]!.body.pop();
    dropped++;
    out = layoutWireframe(device, laid, joins);
  }
  const screenShapes = out.screens.map((pieces) =>
    pieces.map((p): NewShape => (p.type === "text" ? { type: "text", data: { ...p.data, fontFamily: FONT } } : p))
  );
  const linkShapes = joins.map((l, i): NewShape[] => {
    const { points, words } = out.links[i]!;
    const arrow: NewShape = { type: "arrow", data: { points, color: "ink" } };
    return words && l.label !== undefined ? [arrow, labelText(words.x, words.y, l.label)] : [arrow];
  });
  const completes = laid.map((): number[] => []);
  joins.forEach((l, i) => completes[Math.max(l.from, l.to)]!.push(linkShapes[i]!.length));
  const fit = fits(screenShapes.map((s) => s.length), completes);
  dropped += out.cut + laid.length - fit + joins.filter((l) => Math.max(l.from, l.to) >= fit).length;
  const drawn = [...screenShapes.slice(0, fit).flat(), ...linkShapes.filter((_, i) => Math.max(joins[i]!.from, joins[i]!.to) < fit).flat()];
  const shapes = drawn.map((shape) => rounded(shape) as NewShape).filter(isStorable);
  return { shapes, dropped: dropped + drawn.length - shapes.length };
}

// each diagram is laid out whole from one call
const DIAGRAMS: Record<string, (args: any) => { shapes: NewShape[]; dropped: number }> = {
  flowchart: flowchartShapes,
  tree: treeShapes,
  sequence: sequenceShapes,
  sticky_notes: notesShapes,
  wireframe: wireframeShapes,
};

/**
 * Validated tool calls → the shapes they draw. A diagram (a flowchart, a
 * tree or a sequence) is laid out whole, so it is drawn alone: the first one wins and
 * every other call is dropped. Otherwise a shape grows to fit its
 * label, which it carries as its own words (a group's becomes text along its
 * top); whatever comes after a grown shape moves along to keep the gaps the model drew;
 * connect becomes an arrow between two outlines, its label beside it. So the model never has to
 * work out those pixels. `dropped` counts calls that drew nothing: a connect
 * to an unknown id, a repeated id, anything the socket server would refuse,
 * and whole shapes past MAX_DRAWN_SHAPES.
 */
export function toShapes(calls: ToolCall[]): { shapes: NewShape[]; dropped: number; diagram?: string } {
  const diagram = calls.find((c) => Object.hasOwn(DIAGRAMS, c.name));
  if (diagram) {
    const { shapes, dropped } = DIAGRAMS[diagram.name]!(diagram.args);
    return { shapes, dropped: dropped + calls.length - 1, diagram: diagram.name };
  }
  // each shape in the order drawn; an arrow waits for the later of its two ends
  const units: NewShape[] = [];
  const boxes: (Box | null)[] = [];
  const named = new Map<string, { at: Box; unit: number }>();
  let dropped = 0;

  const add = (drawn: NewShape, box: Box | null, id?: string) => {
    if ((id !== undefined && named.has(id)) || !isStorable(drawn)) return void dropped++;
    if (id !== undefined && box) named.set(id, { at: box, unit: units.length });
    units.push(drawn);
    boxes.push(box);
  };
  const words = (label: string | undefined) => (label === undefined ? {} : { label });

  for (const { name, args } of calls) {
    const a = rounded(args) as any;
    if (name === "add_rect") {
      const kind = a.kind === "rectangle" ? undefined : a.kind;
      const fit = fitted(kind, a.width, a.height, a.label);
      const width = round(fit.w);
      const height = round(fit.h);
      const x = round(a.x + (a.width - width) / 2);
      const y = round(a.y + (a.height - height) / 2);
      const box: Box = {
        cx: x + width / 2,
        cy: y + height / 2,
        hw: width / 2,
        hh: height / 2,
        outline: kind === "rhombus" ? "diamond" : kind === "parallelogram" ? "slant" : "box",
        drawn: { hw: a.width / 2, hh: a.height / 2 },
      };
      add({ type: "rect", data: { x, y, width, height, color: a.color, ...(kind && { kind }), ...words(a.label) } }, box, a.id);
    } else if (name === "add_circle") {
      const fit = a.label === undefined ? 0 : circleFor(a.label) / 2;
      const radius = round(Math.max(a.radius, fit));
      const box: Box = { cx: a.x, cy: a.y, hw: radius, hh: radius, outline: "circle", drawn: { hw: a.radius, hh: a.radius } };
      add({ type: "circle", data: { centerX: a.x, centerY: a.y, radius, color: a.color, ...words(a.label) } }, box, a.id);
    } else if (name === "add_text") {
      const fontSize = TEXT_SIZES[a.size as keyof typeof TEXT_SIZES] ?? FONT_SIZE;
      const hw = textWidth(a.text, fontSize) / 2;
      const hh = (fontSize * LINE_HEIGHT) / 2;
      const box: Box = { cx: a.x + hw, cy: a.y + hh, hw, hh, outline: "box", drawn: { hw, hh } };
      add({ type: "text", data: { x: a.x, y: a.y, text: a.text, fontSize, fontFamily: FONT, color: a.color } }, box);
    } else if (name === "add_arrow") {
      add({ type: "arrow", data: { points: [a.from, a.to], color: a.color } }, null);
    }
  }

  const placed = boxes.filter((b): b is Box => b !== null);
  units.forEach((shape, i) => {
    const box = boxes[i];
    if (box && shape.type === "rect" && !shape.data.kind && placed.some((b) => holds(box, b))) {
      box.group = { band: shape.data.label === undefined ? 0 : LABEL_ROOM };
    }
  });
  const labelled = calls.flatMap(({ name, args }) => {
    if (name !== "connect") return [];
    const { from, to, label } = args as { from: string; to: string; label?: string };
    const a = named.get(from)?.at;
    const b = named.get(to)?.at;
    return label !== undefined && a && b && a !== b ? [{ from: a, to: b, label }] : [];
  });
  const sx = stretch(placed, "x", labelled);
  const sy = stretch(placed, "y", labelled);
  const laid = units.map((shape, i): NewShape[] => {
    const box = boxes[i];
    if (!box) {
      // a free arrow runs between places, so its ends move with whatever is there
      const points = (shape.data.points as Point[]).map((p) => ({ x: round(p.x + sx(p.x)), y: round(p.y + sy(p.y)) }));
      return [{ type: shape.type, data: { ...shape.data, points } }];
    }
    const edge = (c: number, h: number) => (box.group ? [c - h, c + h] : [c, c]);
    const [left, right] = edge(box.cx, box.hw).map(sx) as [number, number];
    const [top, bottom] = edge(box.cy, box.hh).map(sy) as [number, number];
    const dx = (left + right) / 2;
    const dy = (top + bottom) / 2;
    box.cx += dx;
    box.cy += dy;
    box.hw += (right - left) / 2;
    box.hh += (bottom - top) / 2;
    if (!box.group) return [moved(shape, dx, dy)];
    const { label, ...d } = shape.data as { x: number; y: number; width: number; height: number; label?: string };
    const rect = { type: "rect", data: { ...d, x: round(d.x + left), y: round(d.y + top), width: round(d.width + right - left), height: round(d.height + bottom - top) } };
    if (label === undefined) return [rect];
    // a group's title runs along its top, clear of the shapes inside it, so it stays separate text
    return [rect, labelText(box.cx, rect.data.y + PAD + wordsOf(label).h / 2, label)];
  });

  // after every shape, so a connect may name a shape the model drew later
  const joins: NewShape[][][] = laid.map(() => []);
  for (const { name, args } of calls) {
    if (name !== "connect") continue;
    const a = args as { from: string; to: string; color: string; label?: string };
    const from = named.get(a.from);
    const to = named.get(a.to);
    const arrow = from && to && a.from !== a.to ? connector(from.at, to.at, a.color) : null;
    if (from && to && arrow) joins[Math.max(from.unit, to.unit)]!.push(a.label === undefined ? [arrow] : [arrow, arrowLabel(arrow, a.label)]);
    else dropped++;
  }

  // whole shapes in the order drawn, each with the arrows it completes (and their words), while they fit; arrows on top
  const kept = fits(laid.map((unit) => unit.length), joins.map((js) => js.map((join) => join.length)));
  for (let i = kept; i < laid.length; i++) dropped += 1 + joins[i]!.length;
  return { shapes: [...laid.slice(0, kept).flat(), ...joins.slice(0, kept).flat(2)], dropped };
}
