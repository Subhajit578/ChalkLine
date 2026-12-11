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

type Area = { left: number; top: number; right: number; bottom: number };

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
