import type { Shape } from "./Game";

/**
 * The narrow undo for AI actions: a stack of what each one did. A drawing is
 * taken back by deleting the shapes it made, a tidy by putting the shapes it
 * moved back where they were. Handwriting typed out also took strokes off the
 * board (`removed`), which come back with its text's undo.
 *
 * Lives only as long as the tab, and only the person who prompted holds it.
 * Undo applies even to shapes edited since - "undo" means "take back what
 * that AI action did".
 */
export type Generation = { id: string; shapeIds: string[]; removed?: Shape[] } | { id: string; before: Shape[] };

/**
 * The newest action that still has shapes on the board (`id`, null when none
 * has), and the stack without it. Actions whose shapes are all gone (deleted
 * by hand, erased, or the board cleared) are dropped on the way, so one undo
 * always does something when anything is left to undo.
 */
export function popLive(
  stack: readonly Generation[],
  isLive: (id: string) => boolean
): { stack: Generation[]; id: string | null; ids: string[]; restore: Shape[]; removed: Shape[] } {
  const rest = [...stack];
  while (rest.length > 0) {
    const top = rest.pop()!;
    const ids = "shapeIds" in top ? top.shapeIds.filter(isLive) : [];
    const restore = "before" in top ? top.before.filter((shape) => isLive(shape.id)) : [];
    const removed = ("shapeIds" in top && top.removed) || [];
    if (ids.length > 0 || restore.length > 0) return { stack: rest, id: top.id, ids, restore, removed };
  }
  return { stack: rest, id: null, ids: [], restore: [], removed: [] };
}
