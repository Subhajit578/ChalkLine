import type { Point } from "./flow";
import type { Size } from "./sequence";

/**
 * A brainstorm's geometry, from sizes alone: each group of sticky notes in a
 * frame, the notes in a grid below the frame's title, the frames side by
 * side and every frame in a row as tall as the tallest. Pure arithmetic;
 * drawTools.ts turns it into shapes.
 */

export type NoteGroup = { count: number; title?: Size };
export type Frame = { x: number; y: number; width: number; height: number };
export type NotesLayout = {
  frames: Frame[];
  /** the centre of each frame's title, or null for a frame with none */
  titles: (Point | null)[];
  /** each note's top-left, by group */
  notes: Point[][];
};

const PAD = 20; // inside a frame, around its notes
const GAP = 16; // between notes
const TITLE_PAD = 10; // above and below a frame's title, as a group's band is drawn
const FRAME_GAP = 40; // between frames, across and down
export const FRAMES_A_ROW = 4;

/** How many columns a group's notes take: a single group squares up, a group among others stays a column. */
export function columnsFor(count: number, alone: boolean): number {
  if (alone) return Math.min(5, Math.ceil(Math.sqrt(count)));
  return count <= 3 ? 1 : count <= 8 ? 2 : 3;
}

export function layoutNotes(groups: NoteGroup[], note: Size): NotesLayout {
  const shaped = groups.map((g) => {
    const cols = Math.min(g.count, columnsFor(g.count, groups.length === 1));
    const rows = Math.ceil(g.count / cols);
    const grid = { width: cols * note.width + (cols - 1) * GAP, height: rows * note.height + (rows - 1) * GAP };
    const band = g.title ? Math.ceil(g.title.height) + 2 * TITLE_PAD : PAD;
    const width = Math.ceil(Math.max(grid.width, g.title?.width ?? 0)) + 2 * PAD;
    return { cols, grid, band, width, height: band + grid.height + PAD };
  });

  const frames: Frame[] = [];
  let top = 0;
  for (let start = 0; start < shaped.length; start += FRAMES_A_ROW) {
    const row = shaped.slice(start, start + FRAMES_A_ROW);
    const height = Math.max(...row.map((f) => f.height));
    let left = 0;
    for (const f of row) {
      frames.push({ x: left, y: top, width: f.width, height });
      left += f.width + FRAME_GAP;
    }
    top += height + FRAME_GAP;
  }

  const titles = groups.map((g, i) => (g.title ? { x: frames[i]!.x + frames[i]!.width / 2, y: frames[i]!.y + TITLE_PAD + g.title.height / 2 } : null));
  const notes = shaped.map((f, i) => {
    const frame = frames[i]!;
    const left = frame.x + Math.floor((frame.width - f.grid.width) / 2);
    return Array.from({ length: groups[i]!.count }, (_, k) => ({
      x: left + (k % f.cols) * (note.width + GAP),
      y: frame.y + f.band + Math.floor(k / f.cols) * (note.height + GAP),
    }));
  });
  return { frames, titles, notes };
}
