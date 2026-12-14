"use client";
import { useEffect } from "react";
import type { Game } from "@/draw/Game";
import type { Palette } from "@/draw/theme";
import { DismissNote, noteStyle, useEscape } from "./ChangesNote";
import { linkStyle } from "./PromptBox";

/**
 * On a board opened from a search result: what was found stays highlighted
 * until this is dismissed. It sits above the "what changed" note, which
 * waits its turn for the board's one highlight. While `quiet` (the board is
 * being read aloud) it gives the highlight and Esc up itself.
 */
export function FoundNote({
  game,
  ids,
  palette,
  onDismiss,
  quiet,
}: {
  game: Game;
  ids: ReadonlySet<string>;
  palette: Palette;
  onDismiss: () => void;
  quiet: boolean;
}) {
  useEffect(() => {
    if (quiet) return;
    game.setHighlighted(ids);
    return () => game.setHighlighted(new Set());
  }, [game, ids, quiet]);
  useEscape(!quiet, onDismiss);

  return (
    <div role="status" style={noteStyle(palette)}>
      <span style={{ flex: "1 1 200px" }}>
        <span style={{ color: palette.panelMuted }}>From your search: </span>
        the match is highlighted.
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button type="button" onClick={() => game.zoomToShapes(ids)} style={{ ...linkStyle(palette), fontSize: 13 }}>
          Show
        </button>
        <DismissNote palette={palette} onClick={onDismiss} />
      </span>
    </div>
  );
}
