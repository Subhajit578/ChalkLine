import type { Point } from "./flow";
import type { Size } from "./sequence";
import type { Frame } from "./notes";

/**
 * Labels for the parts of an image: a column each side of it, every label
 * beside the parts it points at, an arrow from each label to its part.
 * Pure arithmetic in world units, from the image's box on the board;
 * drawTools.ts turns it into shapes.
 */

/** Between the image and a column of labels: past SLACK, so graph.ts never reads a label's arrow as starting on the image. */
export const CALLOUT_GAP = 48;
const LABEL_GAP = 12; // between labels in a column
const SHORT = 4; // how far short of its part an arrow stops
const MAX_A_SIDE = 5;

export type Callouts = {
  /** each label's top-left, in the order of the parts */
  labels: Point[];
  /** each arrow's start, on its label's inner edge, and its end, just short of its part */
  arrows: [Point, Point][];
};

const middle = (f: Frame) => ({ x: f.x + f.width / 2, y: f.y + f.height / 2 });

/**
 * Where the labels for `parts` (boxes inside `image`) go, each `label` big.
 * A part goes on the side its middle is on; a side past five hands the parts
 * nearest the middle to the other. A column runs in the order of what it
 * points at, its labels pushed apart and the whole centred on its parts, so
 * it may run above or below the image. Two arrows that cross swap labels
 * until none do: every swap shortens the arrows in all, so it ends.
 */
export function layoutCallouts(image: Frame, parts: Frame[], label: Size): Callouts {
  const centre = image.x + image.width / 2;
  const byX = (a: number, b: number) => middle(parts[a]!).x - middle(parts[b]!).x;
  const ids = parts.map((_, i) => i);
  const left = ids.filter((i) => middle(parts[i]!).x < centre).sort(byX);
  const right = ids.filter((i) => middle(parts[i]!).x >= centre).sort(byX);
  while (left.length > MAX_A_SIDE) right.unshift(left.pop()!);
  while (right.length > MAX_A_SIDE) left.push(right.shift()!);

  const labels: Point[] = new Array(parts.length);
  const arrows: [Point, Point][] = new Array(parts.length);
  for (const [side, column] of [[-1, left], [1, right]] as const) {
    if (!column.length) continue;
    const x = side < 0 ? image.x - CALLOUT_GAP - label.width : image.x + image.width + CALLOUT_GAP;
    const order = [...column].sort((a, b) => middle(parts[a]!).y - middle(parts[b]!).y);
    const wanted = order.map((i) => middle(parts[i]!).y - label.height / 2);
    const tops: number[] = [];
    for (const y of wanted) tops.push(tops.length ? Math.max(y, tops.at(-1)! + label.height + LABEL_GAP) : y);
    const shift = (wanted.reduce((n, y) => n + y, 0) - tops.reduce((n, y) => n + y, 0)) / tops.length;
    const slots = tops.map((top) => ({ x: side < 0 ? x + label.width : x, y: top + shift + label.height / 2 }));
    const arrow = (slot: number, part: number) => arrowTo(slots[slot]!, parts[part]!);
    for (let pass = 0; pass < 100; pass++) {
      let swapped = false;
      for (let a = 0; a < order.length; a++) {
        for (let b = a + 1; b < order.length; b++) {
          if (!crosses(arrow(a, order[a]!), arrow(b, order[b]!))) continue;
          [order[a], order[b]] = [order[b]!, order[a]!];
          swapped = true;
        }
      }
      if (!swapped) break;
    }
    order.forEach((part, slot) => {
      labels[part] = { x, y: slots[slot]!.y - label.height / 2 };
      arrows[part] = arrow(slot, part);
    });
  }
  return { labels, arrows };
}

/** From a label's inner edge to the nearest point of its part's box, stopping SHORT of it. */
function arrowTo(from: Point, part: Frame): [Point, Point] {
  const to = { x: Math.min(Math.max(from.x, part.x), part.x + part.width), y: Math.min(Math.max(from.y, part.y), part.y + part.height) };
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const back = length > SHORT ? SHORT / length : 0;
  return [from, { x: to.x + (from.x - to.x) * back, y: to.y + (from.y - to.y) * back }];
}

/** Whether two segments cross, touching ends aside. */
export function crosses([p, q]: [Point, Point], [r, s]: [Point, Point]): boolean {
  const turn = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return turn(p, q, r) * turn(p, q, s) < 0 && turn(r, s, p) * turn(r, s, q) < 0;
}
