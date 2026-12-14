"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Game, Shape } from "@/draw/Game";
import { boundsOf } from "@/draw/hitTest";
import { imageDescription } from "@/draw/http";
import { linesOf, type BoardLine } from "@/draw/speech";

const CHECK_MS = 2000;
/** Pictures asked about at each check, so a board full of them stays well inside the server's limit. */
const LOOKUPS = 3;
/** A picture added while the board is open is asked about once more after this long: its description is still being written when it lands. */
const ASK_AGAIN_MS = 60_000;

/**
 * The board as lines of text: `lines` is kept current for the screen-reader
 * list, `linesNow` builds them on the spot for reading aloud. Shapes are
 * replaced, never changed in place, so comparing the list item by item says
 * whether anything moved.
 */
export function useBoardLines(game: Game | undefined, name: string) {
  const [lines, setLines] = useState<BoardLine[]>([]);
  const described = useRef(new Map<string, string>());

  useEffect(() => {
    if (!game) return;
    let seen: Shape[] | null = null;
    let stale = false;
    let stopped = false;
    // the pictures here when the board opened, which are asked about once
    let first: Set<string> | null = null;
    const asked = new Map<string, { at: number; tries: number }>();
    const check = () => {
      const shapes = game.shapes();
      if (!shapes) return;
      if (stale || !seen || shapes.length !== seen.length || shapes.some((s, i) => s !== seen![i])) {
        seen = [...shapes];
        stale = false;
        const next = linesOf(seen, boundsOf, name, described.current);
        setLines((old) => (old.length === next.length && old.every((l, i) => l.text === next[i]!.text) ? old : next));
      }
      first ??= new Set(seen.flatMap((s) => (s.type === "image" ? [s.hash] : [])));
      let room = LOOKUPS;
      for (const s of seen) {
        if (s.type !== "image" || described.current.has(s.hash)) continue;
        const was = asked.get(s.hash);
        if (was && (first.has(s.hash) || was.tries > 1 || Date.now() - was.at < ASK_AGAIN_MS)) continue;
        if (room-- === 0) break;
        asked.set(s.hash, { at: Date.now(), tries: (was?.tries ?? 0) + 1 });
        imageDescription(s.hash)
          .then((text) => {
            if (!text || stopped) return;
            described.current.set(s.hash, text);
            stale = true;
          })
          .catch(() => {});
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [game, name]);

  /** The lines as the board stands this instant, or the selection's: built inside the click that reads them aloud. */
  const linesNow = useCallback(
    (selection: boolean): BoardLine[] => {
      const shapes = selection ? game?.selectedShapes() : game?.shapes();
      if (!shapes) return [{ text: "This board is still loading.", ids: [] }];
      return linesOf([...shapes], boundsOf, selection ? "The selection" : name, described.current);
    },
    [game, name],
  );
  return { lines, linesNow };
}
