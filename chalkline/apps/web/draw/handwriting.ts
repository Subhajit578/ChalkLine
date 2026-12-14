import type { Shape } from "./Game";
import type { Bounds } from "./hitTest";

/**
 * Handwriting to text, the part that reads the board: which pencil strokes
 * are one note, and which notes one request takes. Pure.
 */

/** One piece of handwriting: the strokes that sit together, where they are, and the colour most of them have. */
export type Note = { strokes: Shape[]; box: { x: number; y: number; width: number; height: number }; color: string };

/** Strokes this close always join, however small the writing. */
export const MIN_NOTE_GAP = 12;
/** How far apart strokes still join, as a share of the writing's height: each box grows by this much of it. */
const GAP_SHARE = 0.6;

/** Notes read in one request: what the server takes (`MAX_HANDWRITING_NOTES` in @repo/common). */
export const HANDWRITING_NOTES = 8;
// shortcut: an Undo puts each stroke back as its own message and the socket server queues 500 writes a board, upgrade when there is one message that creates many shapes
export const HANDWRITING_STROKES = 250;

/** The long edge a note's picture aims for, in pixels: plenty for a model to read, well under what it resizes. */
const NOTE_EDGE = 1024;

/**
 * The selection's pencil strokes as notes, in reading order: rows from the
 * top, each from the left. Two strokes are together when their boxes, each
 * grown by the gap, touch; so letters join into words, words into a line and
 * lines into a note, while notes a few letters apart stay apart. The gap
 * follows the writing's size, read from its taller strokes: crossbars and
 * dots have almost no height, and block capitals are mostly those. Anything
 * that isn't a pencil stroke is left out.
 */
export function notesOf(shapes: readonly Shape[], boundsOf: (shape: Shape) => Bounds): Note[] {
  const strokes = shapes.filter((s) => s.type === "pencil");
  const boxes = strokes.map(boundsOf);
  const heights = boxes.map((b) => b.bottom - b.top).sort((a, b) => a - b);
  const reach = 2 * Math.max(MIN_NOTE_GAP, GAP_SHARE * (heights[Math.ceil((heights.length - 1) * 0.75)] ?? 0));

  // union-find, comparing each stroke only with those starting before its grown box ends
  const group = strokes.map((_, i) => i);
  const find = (i: number) => {
    while (group[i] !== i) i = group[i] = group[group[i]!]!;
    return i;
  };
  const byLeft = strokes.map((_, i) => i).sort((a, b) => boxes[a]!.left - boxes[b]!.left);
  byLeft.forEach((i, at) => {
    const a = boxes[i]!;
    for (let next = at + 1; next < byLeft.length; next++) {
      const b = boxes[byLeft[next]!]!;
      if (b.left > a.right + reach) break;
      if (b.top <= a.bottom + reach && a.top <= b.bottom + reach) group[find(i)] = find(byLeft[next]!);
    }
  });

  const found = new Map<number, { strokes: Shape[]; box: Bounds }>();
  strokes.forEach((stroke, i) => {
    const b = boxes[i]!;
    const note = found.get(find(i));
    if (!note) found.set(find(i), { strokes: [stroke], box: { ...b } });
    else {
      note.strokes.push(stroke);
      note.box = { left: Math.min(note.box.left, b.left), top: Math.min(note.box.top, b.top), right: Math.max(note.box.right, b.right), bottom: Math.max(note.box.bottom, b.bottom) };
    }
  });

  const notes = [...found.values()]
    .map(({ strokes: own, box }) => ({
      strokes: own,
      // never empty: a lone dash has no height, and the server refuses a box without any
      box: { x: box.left, y: box.top, width: Math.max(1, box.right - box.left), height: Math.max(1, box.bottom - box.top) },
      color: commonest(own.map((s) => s.color)),
    }))
    .sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);

  // a row is every note that starts above the middle of its topmost one's height
  const ordered: Note[] = [];
  while (notes.length > 0) {
    const floor = notes[0]!.box.y + notes[0]!.box.height / 2;
    const row = notes.filter((n) => n.box.y <= floor);
    ordered.push(...row.sort((a, b) => a.box.x - b.box.x));
    notes.splice(0, notes.length, ...notes.filter((n) => n.box.y > floor));
  }
  return ordered;
}

/** The value most of them have; the first of those when several tie. */
function commonest(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

/** The notes one request reads: the first in reading order, within both limits. None when the first alone has too many strokes. */
export function firstNotes(notes: readonly Note[]): Note[] {
  const taken: Note[] = [];
  let strokes = 0;
  for (const note of notes) {
    if (taken.length === HANDWRITING_NOTES || strokes + note.strokes.length > HANDWRITING_STROKES) break;
    strokes += note.strokes.length;
    taken.push(note);
  }
  return taken;
}

/** The scale a note's picture is drawn at, for a picture `width` by `height` on the board: about NOTE_EDGE on its long edge, never under half size or over three times. */
export const noteScale = (width: number, height: number) => Math.min(3, Math.max(0.5, NOTE_EDGE / Math.max(width, height)));
