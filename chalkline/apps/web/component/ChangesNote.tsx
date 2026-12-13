"use client";
import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { X } from "lucide-react";
import type { Game } from "@/draw/Game";
import { getChanges } from "@/draw/http";
import { changedIds, changesSentence, type BoardChanges } from "@/draw/changes";
import type { Palette } from "@/draw/theme";
import { linkStyle } from "./PromptBox";

/** The box a note under the faces sits in. */
export const noteStyle = (palette: Palette): CSSProperties => ({
  display: "flex",
  alignItems: "baseline",
  flexWrap: "wrap",
  gap: "4px 10px",
  maxWidth: 380,
  padding: "8px 10px 8px 12px",
  borderRadius: 12,
  background: palette.panel,
  border: `1px solid ${palette.panelBorder}`,
  color: palette.panelText,
  backdropFilter: "blur(8px)",
  fontSize: 13,
  lineHeight: 1.4,
});

/** Esc dismisses a note while `active`, unless the key was meant for a field or a dialog. */
export function useEscape(active: boolean, dismiss: () => void) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      dismiss();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, dismiss]);
}

/** A note's ×. */
export function DismissNote({ palette, onClick }: { palette: Palette; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Dismiss"
      title="Dismiss (Esc)"
      style={{ display: "flex", padding: 0, border: "none", background: "none", color: palette.panelMuted, cursor: "pointer" }}
    >
      <X size={14} />
    </button>
  );
}

/**
 * What others added or changed while you were away, under the faces in the
 * corner, with those shapes highlighted until it's dismissed. Nothing on a
 * first visit, or when nobody else did anything. While `quiet` it keeps its
 * sentence but leaves the highlight and Esc to the note above it.
 */
export function ChangesNote({
  game,
  roomId,
  palette,
  onSummarise,
  quiet,
}: {
  game: Game;
  roomId: string;
  palette: Palette;
  onSummarise: (ids: string[]) => void;
  quiet: boolean;
}) {
  const [changes, setChanges] = useState<BoardChanges | null>(null);
  const ids = useMemo(() => (changes ? changedIds(changes) : new Set<string>()), [changes]);

  useEffect(() => {
    let cancelled = false;
    getChanges(roomId)
      .then((found) => !cancelled && setChanges(changesSentence(found) ? found : null))
      .catch((err) => console.warn("[changes] could not load what changed on this board", err));
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  useEffect(() => {
    if (ids.size === 0 || quiet) return;
    game.setHighlighted(ids);
    return () => game.setHighlighted(new Set());
  }, [game, ids, quiet]);

  const dismiss = useCallback(() => setChanges(null), []);
  useEscape(changes !== null && !quiet, dismiss);

  if (!changes) return null;
  const link = { ...linkStyle(palette), fontSize: 13 };
  return (
    <div role="status" style={noteStyle(palette)}>
      <span style={{ flex: "1 1 200px" }}>
        <span style={{ color: palette.panelMuted }}>Since you were last here: </span>
        {changesSentence(changes)}
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button type="button" onClick={() => game.zoomToShapes(ids)} style={link}>
          Show
        </button>
        <button type="button" onClick={() => onSummarise([...ids])} title="Ask ChalkLine AI what changed" style={link}>
          Summarise
        </button>
        <DismissNote palette={palette} onClick={dismiss} />
      </span>
    </div>
  );
}
