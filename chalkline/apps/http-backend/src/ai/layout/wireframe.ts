import type { Point } from "./flow";
import { clipTo, widthOf, wrap } from "./text";

/**
 * A wireframe's geometry: each screen a frame, phone or desktop sized, its
 * name along the top, a bar across the top, the body stacked down the
 * middle and the main sections in a tab bar (phone) or a sidebar (desktop).
 * Screens run left to right; a link between neighbours is a straight arrow
 * between their frames, any other runs over the top in a lane of its own.
 * Text is broken into lines here, since free text doesn't wrap. Nothing
 * inside a frame is a line, and every box has words in or on it: the board
 * reader takes a line inside a box for an arrow from the box to itself.
 * Pure arithmetic on estimated text; drawTools.ts turns it into shapes.
 */

export type Device = "phone" | "desktop";
export const PART_KINDS = ["heading", "text", "link", "button", "input", "checkbox", "image", "list", "card", "tabs", "divider", "avatar", "box"] as const;
export type PartKind = (typeof PART_KINDS)[number];
export type Leaf = { kind: PartKind; text: string; items: string[]; primary: boolean };
export type Part = Leaf | { kind: "row"; parts: Leaf[] };
export type WireScreen = { title: string; header?: string; nav: string[]; body: Part[] };
export type WireLink = { from: number; to: number; label?: string };

type Ink = "ink" | "blue";
/** A shape as placed here; drawTools.ts adds the font. */
export type Piece =
  | { type: "rect"; data: { x: number; y: number; width: number; height: number; color: Ink; fill?: "none" | "solid"; label?: string } }
  | { type: "circle"; data: { centerX: number; centerY: number; radius: number; color: Ink; label?: string } }
  | { type: "text"; data: { x: number; y: number; text: string; fontSize: number; color: Ink } };
export type Frame = { x: number; y: number; width: number; height: number };
export type WireframeLayout = {
  /** each screen's shapes, its frame first so it sits underneath */
  screens: Piece[][];
  frames: Frame[];
  /** each link's arrow, and the middle of its words */
  links: { points: Point[]; words?: Point }[];
  /** tabs left out because their strip was too narrow for them */
  cut: number;
};

const LINE = 1.25;
const PAD = 10; // a box's words from its outline, as the browser lays them out
const LABEL_SIZE = 20; // a box's words are always this size
const TEXT_SIZE = 16;
export const BAND = 45; // a screen's name: a 20px line with 10px above and below, as Draw draws a group's title
const INSET = 8; // bars from the frame's edge
const BAR = 56;
const BOX = 48; // a button or input
const CELL = 44; // a list row, a tab strip, a sidebar item
const ROW_GAP = 12; // between a row's parts
const SIDEBAR = 200;
const LANE = 60; // between arrows' runs: words sit 22px from their own, so always nearer it than the next
const WORDS_PAD = 10; // between an arrow and its words
const ARROW_GAP = 6;
const SCREEN_GAP = 120;
const SLOT = 48; // the narrowest a tab may be
// a box is sized for its words as if they took a tenth more room, since the browser wraps them with its own measure;
// free text needs none, as the estimate already runs wider than real text (0.46-0.5 of the size a character, measured)
const SLACK = 0.9;
export const DEVICES = {
  phone: { width: 360, minHeight: 720, margin: 16, gap: 16, heading: 24, image: 180 },
  desktop: { width: 960, minHeight: 600, margin: 24, gap: 20, heading: 32, image: 240 },
} as const;

const rect = (x: number, y: number, width: number, height: number, color: Ink, fill: "none" | "solid" | undefined, label?: string): Piece => ({
  type: "rect",
  data: { x, y, width, height, color, ...(fill && { fill }), ...(label && { label }) },
});
/** A person's initial, as a mail app shows it: one letter fits any avatar, two don't (MW). */
const initial = (name: string) => (Array.from(name.trim())[0] ?? "").toUpperCase();

/** Free text broken to fit `width`. */
function words(x: number, y: number, width: number, text: string, size: number, color: Ink): { pieces: Piece[]; h: number } {
  const lines = wrap(text, width, size);
  return { pieces: [{ type: "text", data: { x, y, text: lines.join("\n"), fontSize: size, color } }], h: lines.length * size * LINE };
}

/** One line of free text, cut to fit `width`, centred on `cx` when given. */
function oneLine(x: number, y: number, width: number, text: string, color: Ink, cx?: number): Piece {
  const shown = clipTo(text, width, TEXT_SIZE);
  const left = cx === undefined ? x : Math.round(cx - widthOf(shown, TEXT_SIZE) / 2);
  return { type: "text", data: { x: left, y, text: shown, fontSize: TEXT_SIZE, color } };
}

/** How tall a box must be for its words, as the browser wraps them, and never less than `min`. */
const boxHeight = (label: string, width: number, min: number) =>
  Math.max(min, wrap(label, (width - 2 * PAD) * SLACK, LABEL_SIZE).length * LABEL_SIZE * LINE + 2 * PAD);

/** A strip of equal slots with a word or two in each, the first in blue: tabs, or a phone's tab bar. As many as fit; `cut` counts the rest. */
function strip(x: number, y: number, w: number, h: number, items: string[]): { pieces: Piece[]; cut: number } {
  const shown = items.slice(0, Math.max(1, Math.floor(w / SLOT)));
  const slot = w / shown.length;
  const top = y + (h - TEXT_SIZE * LINE) / 2;
  return {
    pieces: [rect(x, y, w, h, "ink", "none"), ...shown.map((item, i) => oneLine(x, top, slot - 8, item, i === 0 ? "blue" : "ink", x + slot * (i + 0.5)))],
    cut: items.length - shown.length,
  };
}

function place(p: Leaf, x: number, y: number, w: number, device: Device): { pieces: Piece[]; h: number; cut?: number } {
  const look = DEVICES[device];
  switch (p.kind) {
    case "heading":
      return words(x, y, w, p.text, look.heading, "ink");
    case "text":
      return words(x, y, w, p.text, TEXT_SIZE, "ink");
    case "link":
      return { pieces: [oneLine(x, y, w, p.text, "blue")], h: TEXT_SIZE * LINE };
    case "button": {
      // full width on a phone; on a desktop as wide as its words need
      const width = device === "phone" ? w : Math.min(w, Math.max(120, Math.ceil(widthOf(p.text, LABEL_SIZE) / SLACK) + 4 * PAD));
      const h = boxHeight(p.text, width, BOX);
      return { pieces: [rect(x, y, width, h, p.primary ? "blue" : "ink", p.primary ? "solid" : "none", p.text)], h };
    }
    case "input": {
      const width = device === "phone" ? w : Math.min(w, 480);
      const h = boxHeight(p.text, width, BOX);
      return { pieces: [rect(x, y, width, h, "ink", "none", p.text)], h };
    }
    // one text, its box a character, so there's no box without words
    case "checkbox":
      return words(x, y, w, `☐ ${p.text}`, TEXT_SIZE, "ink");
    case "image": {
      const h = boxHeight(p.text, w, Math.min(look.image, Math.max(80, Math.round(w * 0.6))));
      // hatched, the way a picture's place is sketched
      return { pieces: [rect(x, y, w, h, "ink", undefined, p.text)], h };
    }
    // an outline holding its rows: lines between them would read as arrows
    case "list":
      return {
        pieces: [
          rect(x, y, w, p.items.length * CELL, "ink", "none"),
          ...p.items.map((item, i) => oneLine(x + 12, y + i * CELL + (CELL - TEXT_SIZE * LINE) / 2, w - 24, item, "ink")),
        ],
        h: p.items.length * CELL,
      };
    case "card": {
      const title = words(x + 12, y + 12, w - 24, p.text, LABEL_SIZE, "ink");
      const pieces: Piece[] = [];
      let below = y + 12 + title.h;
      for (const item of p.items) {
        const said = words(x + 12, below + 6, w - 24, item, TEXT_SIZE, "ink");
        pieces.push(...said.pieces);
        below += 6 + said.h;
      }
      const h = below + 12 - y;
      return { pieces: [rect(x, y, w, h, "ink", "none"), ...title.pieces, ...pieces], h };
    }
    case "tabs":
      return { ...strip(x, y, w, CELL, p.items), h: CELL };
    // a gap: a line here would read as an arrow
    case "divider":
      return { pieces: [], h: 0 };
    // hatched like a photo, with the person's initial on it, and their name beside it where there's room
    case "avatar": {
      const label = initial(p.text);
      const circle: Piece = { type: "circle", data: { centerX: x + 32, centerY: y + 32, radius: 32, color: "ink", ...(label && { label }) } };
      const room = w - 76;
      return { pieces: [circle, ...(room >= SLOT ? [oneLine(x + 76, y + 32 - (TEXT_SIZE * LINE) / 2, room, p.text, "ink")] : [])], h: 64 };
    }
    case "box": {
      const h = boxHeight(p.text, w, BOX);
      return { pieces: [rect(x, y, w, h, "ink", "none", p.text)], h };
    }
  }
}

/** One screen, its frame's top-left at (x, 0): its shapes, frame first, and the frame. */
function screenAt(s: WireScreen, x: number, device: Device): { pieces: Piece[]; frame: Frame; cut: number } {
  const look = DEVICES[device];
  const width = look.width;
  // the screen's name, centred in the band along the frame's top
  const name = clipTo(s.title, width - 2 * look.margin, LABEL_SIZE);
  const pieces: Piece[] = [
    { type: "text", data: { x: Math.round(x + width / 2 - widthOf(name, LABEL_SIZE) / 2), y: PAD, text: name, fontSize: LABEL_SIZE, color: "ink" } },
  ];

  let y = BAND;
  if (s.header !== undefined) {
    const label = clipTo(s.header, (width - 2 * INSET - 2 * PAD) * SLACK, LABEL_SIZE);
    pieces.push(rect(x + INSET, y, width - 2 * INSET, BAR, "ink", "none", label));
    y += BAR;
  }
  const sidebar = device === "desktop" && s.nav.length > 0;
  const left = sidebar ? x + INSET + SIDEBAR + look.margin : x + look.margin;
  const w = x + width - look.margin - left;
  const navTop = y;
  let cut = 0;
  y += look.gap;
  for (const part of s.body) {
    const n = part.kind === "row" ? part.parts.length : 1;
    const col = Math.floor((w - (n - 1) * ROW_GAP) / n);
    const placed = (part.kind === "row" ? part.parts : [part]).map((leaf, i) => place(leaf, left + i * (col + ROW_GAP), y, col, device));
    for (const p of placed) {
      pieces.push(...p.pieces);
      cut += p.cut ?? 0;
    }
    y += Math.max(0, ...placed.map((p) => p.h)) + look.gap;
  }
  const tabBar = device === "phone" && s.nav.length > 0;
  const height = Math.max(look.minHeight, y + (tabBar ? BAR + INSET : look.margin - look.gap));
  if (tabBar) {
    const bar = strip(x + INSET, height - INSET - BAR, width - 2 * INSET, BAR, s.nav);
    pieces.push(...bar.pieces);
    cut += bar.cut;
  }
  if (sidebar) {
    const top = navTop + (s.header !== undefined ? INSET : 0);
    pieces.push(rect(x + INSET, top, SIDEBAR, height - INSET - top, "ink", "none"));
    s.nav.forEach((item, i) => pieces.push(oneLine(x + INSET + 16, top + i * CELL + (CELL - TEXT_SIZE * LINE) / 2, SIDEBAR - 32, item, i === 0 ? "blue" : "ink")));
  }
  const frame = { x, y: 0, width, height };
  return { pieces: [rect(x, 0, width, height, "ink", "none"), ...pieces], frame, cut };
}

export function layoutWireframe(device: Device, screens: WireScreen[], links: WireLink[]): WireframeLayout {
  const width = DEVICES[device].width;
  const near = (l: WireLink) => Math.abs(l.from - l.to) === 1;
  const wordsWidth = (l: WireLink) => (l.label === undefined ? 0 : widthOf(l.label, LABEL_SIZE));
  // each gap is wide enough for the words of the links that sit in it: between neighbours, or just after a run over the top leaves its screen
  const gapAfter = (l: WireLink) => (near(l) ? Math.min(l.from, l.to) : l.to > l.from ? l.from : l.from - 1);
  const gaps = screens.slice(1).map(() => SCREEN_GAP);
  for (const l of links) {
    const g = gapAfter(l);
    if (g >= 0 && g < gaps.length) gaps[g] = Math.max(gaps[g]!, Math.ceil(wordsWidth(l)) + 2 * (ARROW_GAP + 2 * WORDS_PAD));
  }
  const lefts = [0];
  gaps.forEach((g, i) => lefts.push(lefts[i]! + width + g));
  const laid = screens.map((s, i) => screenAt(s, lefts[i]!, device));
  const frames = laid.map((l) => l.frame);

  // a link's words sit above its level run
  const wordsOver = (cx: number, y: number) => ({ x: cx, y: y - WORDS_PAD - (LABEL_SIZE * LINE) / 2 });
  const between = new Map<string, number>();
  let lanes = 0;
  const routed = links.map((l): { points: Point[]; words?: Point } => {
    const [a, b] = [frames[l.from]!, frames[l.to]!];
    if (near(l)) {
      // neighbours: level arrows in the gap, below one another, all within both frames' height
      const key = String(Math.min(l.from, l.to));
      const k = between.get(key) ?? 0;
      between.set(key, k + 1);
      const y = Math.round(Math.min(a.height, b.height) / 2 + k * LANE);
      const right = l.to > l.from;
      const [x1, x2] = right ? [a.x + a.width + ARROW_GAP, b.x - ARROW_GAP] : [a.x - ARROW_GAP, b.x + b.width + ARROW_GAP];
      return { points: [{ x: x1, y }, { x: x2, y }], ...(l.label !== undefined && { words: wordsOver((x1 + x2) / 2, y) }) };
    }
    // over the top, each in its own lane, rising off-centre so two from one frame don't overlap
    const lane = lanes++;
    const y = -40 - lane * LANE;
    const dx = (lane % 4) * 20 - 30;
    const [x1, x2] = [a.x + a.width / 2 + dx, b.x + b.width / 2 + dx];
    const g = gapAfter(l);
    const gapMiddle = lefts[g]! + width + gaps[g]! / 2;
    return {
      points: [{ x: x1, y: -ARROW_GAP }, { x: x1, y }, { x: x2, y }, { x: x2, y: -ARROW_GAP }],
      ...(l.label !== undefined && { words: wordsOver(gapMiddle, y) }),
    };
  });
  return { screens: laid.map((l) => l.pieces), frames, links: routed, cut: laid.reduce((sum, l) => sum + l.cut, 0) };
}
