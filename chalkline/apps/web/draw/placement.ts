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
 * `gap`. Back to `centre` if none of the `tries` is clear.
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
  return centre;
}
