/**
 * The narrow undo for AI generations: a stack of the shape ids each one made.
 *
 * Lives only as long as the tab, and only the person who prompted holds it.
 * Undo removes a generation's shapes even if they were edited since - "undo"
 * means "take back what that generation made".
 */
export type Generation = { id: string; shapeIds: string[] };

/**
 * The newest generation that still has shapes on the board, and the stack
 * without it. Generations whose shapes are all gone (deleted by hand, erased,
 * or the board cleared) are dropped on the way, so one undo always removes
 * something when anything is left to remove.
 */
export function popLive(
  stack: readonly Generation[],
  isLive: (id: string) => boolean
): { stack: Generation[]; ids: string[] } {
  const rest = [...stack];
  while (rest.length > 0) {
    const ids = rest.pop()!.shapeIds.filter(isLive);
    if (ids.length > 0) return { stack: rest, ids };
  }
  return { stack: rest, ids: [] };
}
