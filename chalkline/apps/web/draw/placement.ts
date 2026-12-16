import type { Edge } from "./routing";

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/**
 * Where a panel pinned in the top-right corner moves when the toolbar covers
 * it (a narrow window, or docked there): just below a horizontal bar, or
 * beside a vertical one. Nothing when the corner is clear.
 */
export function clearOfToolbar(
  bar: Box,
  panel: { width: number; height: number },
  viewWidth: number,
  margin: number
): { top?: number; right?: number } {
  const covered =
    bar.right > viewWidth - margin - panel.width &&
    bar.left < viewWidth - margin &&
    bar.top < margin + panel.height &&
    bar.bottom > margin;
  if (!covered) return {};
  return bar.width < bar.height ? { right: viewWidth - bar.left + 8 } : { top: bar.bottom + 8 };
}

export type Area = { left: number; top: number; right: number; bottom: number };

/**
 * Where a bar docked `offset` px along `edge` sits: on screen, and clear of
 * each of `avoid` (the toolbar, the top-right corner). It slides along its
 * edge to the nearest clear spot; when the edge has none, it moves in to sit
 * just inside what is in the way. `inset` is its distance from the edge.
 */
export function dockSpot(
  edge: Edge,
  offset: number,
  bar: { width: number; height: number },
  view: { width: number; height: number },
  margin: number,
  avoid: Area[]
): { offset: number; inset: number } {
  const gap = 8;
  const across = edge === "top" || edge === "bottom";
  const [length, thick] = across ? [bar.width, bar.height] : [bar.height, bar.width];
  const [span, depth] = across ? [view.width, view.height] : [view.height, view.width];
  // each one's extent along the edge, and how far in from the edge it starts and ends
  const parts = avoid.map((a) => ({
    from: across ? a.left : a.top,
    to: across ? a.right : a.bottom,
    near: { top: a.top, bottom: view.height - a.bottom, left: a.left, right: view.width - a.right }[edge],
    far: { top: a.bottom, bottom: view.height - a.top, left: a.right, right: view.width - a.left }[edge],
  }));
  const blocking = (at: number, inset: number) =>
    parts.filter((p) => at < p.to + gap && p.from - gap < at + length && inset < p.far + gap && p.near - gap < inset + thick);
  const at = Math.max(margin, Math.min(offset, span - length - margin));
  const inTheWay = blocking(at, margin);
  if (inTheWay.length === 0) return { offset: at, inset: margin };
  const slid = parts
    .flatMap((p) => [p.from - gap - length, p.to + gap])
    .filter((o) => o >= margin && o <= span - length - margin && blocking(o, margin).length === 0)
    .sort((p, q) => Math.abs(p - at) - Math.abs(q - at))[0];
  if (slid !== undefined) return { offset: slid, inset: margin };
  const inward = Math.max(...inTheWay.map((p) => p.far)) + gap;
  // no clear spot on screen: it stays on its edge, under the toolbar
  return { offset: at, inset: inward + thick <= depth - margin ? inward : margin };
}

/**
 * What is left of a `view` once bars along its edges (the toolbar, the AI
 * panel) are taken off: each one trims the side it sits nearest to.
 */
export function freeArea(view: { width: number; height: number }, bars: Area[]): Area {
  const free = { left: 0, top: 0, right: view.width, bottom: view.height };
  for (const bar of bars) {
    const gaps = { top: bar.top, bottom: view.height - bar.bottom, left: bar.left, right: view.width - bar.right };
    const nearest = Math.min(gaps.top, gaps.bottom, gaps.left, gaps.right);
    if (gaps.top === nearest) free.top = Math.max(free.top, bar.bottom);
    else if (gaps.bottom === nearest) free.bottom = Math.min(free.bottom, bar.top);
    else if (gaps.left === nearest) free.left = Math.max(free.left, bar.right);
    else free.right = Math.min(free.right, bar.left);
  }
  return free;
}

/**
 * Where to centre a new drawing of `size`: on `centre` if that covers nothing
 * in `taken`, else the first clear spot stepping right by its own width plus
 * `gap`. If none of the `tries` is clear, just past the last thing in its
 * row, so it never lands on anything.
 */
export function clearSpot(
  size: { width: number; height: number },
  centre: { x: number; y: number },
  taken: Area[],
  gap = 60,
  tries = 10
): { x: number; y: number } {
  const margin = gap / 2;
  for (let step = 0; step < tries; step++) {
    const x = centre.x + step * (size.width + gap);
    const left = x - size.width / 2 - margin;
    const right = x + size.width / 2 + margin;
    const top = centre.y - size.height / 2 - margin;
    const bottom = centre.y + size.height / 2 + margin;
    if (!taken.some((a) => a.left < right && left < a.right && a.top < bottom && top < a.bottom)) return { x, y: centre.y };
  }
  const [top, bottom] = [centre.y - size.height / 2 - margin, centre.y + size.height / 2 + margin];
  const end = taken.reduce((r, a) => (a.top < bottom && top < a.bottom ? Math.max(r, a.right) : r), centre.x - size.width / 2 - margin);
  return { x: end + margin + size.width / 2, y: centre.y };
}

/** The most boxes an annotate request names: what the server takes (`MAX_ANNOTATE_TAKEN` in @repo/common). */
export const ANNOTATE_TAKEN = 200;
/** How far from an image its labels can land: a row of eight is 1,524 wide. */
const ANNOTATE_REACH = 800;

/**
 * What labels around `box` have to keep off: the boxes of `others` within
 * reach of it, the nearest first. One that `box` sits inside is a frame
 * around it, not something in the way. A box with no width or height (a
 * level line) is given some, since the server refuses one without.
 */
export function takenNear(box: Area, others: readonly Area[]): { x: number; y: number; width: number; height: number }[] {
  const gap = (o: Area) => Math.max(o.left - box.right, box.left - o.right, o.top - box.bottom, box.top - o.bottom, 0);
  return others
    .filter((o) => gap(o) <= ANNOTATE_REACH && !(o.left <= box.left && o.top <= box.top && o.right >= box.right && o.bottom >= box.bottom))
    .sort((a, b) => gap(a) - gap(b))
    .slice(0, ANNOTATE_TAKEN)
    .map((o) => ({ x: o.left, y: o.top, width: Math.max(1, o.right - o.left), height: Math.max(1, o.bottom - o.top) }));
}

/**
 * Where the AI panel sits down the `side` of a `view`, the full height: beside
 * a bar that runs down that same side, and below or above anything else in
 * its column, such as the toolbar across the top or the top-right corner.
 */
export function sidePanelSpot(
  side: "left" | "right",
  width: number,
  view: { width: number; height: number },
  margin: number,
  avoid: Area[]
): { inset: number; top: number; bottom: number } {
  const gap = 8;
  // how far in from the panel's side each one starts and ends
  const span = (a: Area) => (side === "left" ? { near: a.left, far: a.right } : { near: view.width - a.right, far: view.width - a.left });
  const tall = (a: Area) => a.bottom - a.top > view.height / 2;
  let inset = margin;
  for (const a of avoid) if (tall(a) && span(a).near < inset + width) inset = Math.max(inset, span(a).far + gap);
  let top = margin;
  let bottom = margin;
  for (const a of avoid) {
    const { near, far } = span(a);
    if (tall(a) || far <= inset || near >= inset + width) continue;
    if (a.top + a.bottom < view.height) top = Math.max(top, a.bottom + gap);
    else bottom = Math.max(bottom, view.height - a.top + gap);
  }
  return { inset, top, bottom };
}
