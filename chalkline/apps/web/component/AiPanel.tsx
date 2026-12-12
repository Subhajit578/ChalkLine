"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import axios from "axios";
import { ArrowUp, GripVertical, Loader2, Sparkles, X } from "lucide-react";
import type { Game } from "@/draw/Game";
import { aiDraw, aiTidy } from "@/draw/http";
import type { Area } from "@/draw/placement";
import type { Palette } from "@/draw/theme";
import { listAiKeys } from "@/lib/aiKeys";
import { errorMessage } from "@/lib/errors";
import { DOCK_MARGIN, useDock, type Dock } from "./useDock";

/** the same cap as MAX_AI_PROMPT in @repo/common/types, which the server enforces */
const MAX_LENGTH = 1000;

type Status =
  | { kind: "idle" }
  | { kind: "busy" }
  // undoId: the AI action the message is about, which the Undo beside it takes back
  | { kind: "done"; message: string; undoId: string | null }
  | { kind: "error"; message: string };

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const skipped = (n: number) => (n > 0 ? ` · ${n} skipped` : "");

/** As wide as a bar along the top or bottom, narrower down a side. */
const widthOn = (edge: Dock["edge"]) => (edge === "top" || edge === "bottom" ? 520 : 340);

/**
 * Ask ChalkLine AI: with nothing selected it draws what you describe; with
 * two or more shapes selected it tidies them. Docks to any edge the way the
 * toolbar does, and keeps clear of it; the board stays usable underneath -
 * you can change the selection while it is open.
 */
export function AiPanel({
  game,
  roomId,
  palette,
  selectionCount,
  viewport,
  avoid,
  dock,
  onDock,
  toolbar,
  onClose,
}: {
  game: Game;
  roomId: string;
  palette: Palette;
  selectionCount: number;
  viewport: { w: number; h: number };
  /** what it must not cover: the toolbar and the top-right corner */
  avoid: Area[];
  /** where it was left last time, if it has been open before */
  dock: Dock | null;
  onDock: (dock: Dock) => void;
  /** where the toolbar is on screen, so a new drawing is not put under it */
  toolbar: Area | null;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [using, setUsing] = useState("");
  const [noKey, setNoKey] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const {
    ref: panel,
    dock: docked,
    dragging,
    style: placed,
    grip,
  } = useDock<HTMLElement>({
    // first time open: the bottom centre
    initial: dock ?? { edge: "bottom", offset: (window.innerWidth - Math.min(widthOn("bottom"), window.innerWidth - 2 * DOCK_MARGIN)) / 2 },
    viewport,
    avoid,
    onDock,
  });
  const field = useRef<HTMLTextAreaElement>(null);
  const keyLink = useRef<HTMLAnchorElement>(null);
  const lastSent = useRef<string | null>(null);
  // focus goes back where it came from on close: ✨, or wherever "/" was pressed
  const opener = useRef(document.activeElement as HTMLElement | null);
  const close = () => {
    opener.current?.focus();
    onClose();
  };

  const mode = selectionCount >= 2 ? "tidy" : "draw";
  const busy = status.kind === "busy";
  const canSend = !busy && !noKey && (mode === "tidy" || text.trim() !== "");

  // a drawing prompt already sent must not become a tidy instruction (or the other way round)
  useEffect(() => {
    setText((current) => (current === lastSent.current ? "" : current));
  }, [mode]);

  useEffect(() => {
    field.current?.focus();
    let cancelled = false;
    listAiKeys()
      .then((keys) => {
        if (cancelled) return;
        const key = keys.find((k) => k.isDefault) ?? keys[0];
        if (!key) setNoKey(true);
        else setUsing(`${key.label} · ${key.defaultModel ?? "no model chosen"}`);
      })
      // the request itself will say what is wrong
      .catch(() => {});
    return () => {
      cancelled = true;
      // closing the panel mid-request cancels it, which also stops the provider call
      abort.current?.abort();
    };
  }, []);

  // no key means no text box to type in: land on the way to add one
  useEffect(() => {
    if (noKey) keyLink.current?.focus();
  }, [noKey]);

  async function send() {
    if (!canSend) return;
    // a clicked Send would otherwise keep focus, and Backspace there deletes the selection on the board
    field.current?.focus();
    const sent = text;
    const instruction = text.trim();
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      if (mode === "tidy") {
        const { ids, boxes } = game.tidyTarget();
        const { ops, rejected } = await aiTidy(roomId, instruction, boxes, controller.signal);
        const { count: moved, undoId } = game.applyTidy(ops, ids);
        setStatus({ kind: "done", message: moved > 0 ? `Tidied ${count(moved, "shape")}${skipped(rejected)}` : "They were already tidy", undoId });
      } else {
        const result = await aiDraw(roomId, instruction, controller.signal);
        const covered = [panel.current?.getBoundingClientRect(), toolbar].filter((area): area is Area => area != null);
        const { count: drawn, undoId } = game.applyGeneration(result, covered);
        setStatus({ kind: "done", message: `Drew ${count(drawn, "shape")}${skipped(result.rejected)}`, undoId });
      }
      lastSent.current = sent;
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  const surface: CSSProperties = {
    background: palette.panel,
    border: `1px solid ${palette.panelBorder}`,
    color: palette.panelText,
    backdropFilter: "blur(8px)",
  };
  const quiet: CSSProperties = {
    display: "grid",
    placeItems: "center",
    padding: 4,
    border: "none",
    borderRadius: 999,
    background: "transparent",
    color: palette.panelMuted,
    cursor: "pointer",
  };
  const link: CSSProperties = {
    padding: 0,
    border: "none",
    background: "none",
    color: palette.accent,
    font: "inherit",
    textDecoration: "underline",
    cursor: "pointer",
  };

  return (
    <section
      ref={panel}
      aria-label="Ask ChalkLine AI"
      onKeyDown={(e) => {
        // keys pressed in the panel are the panel's: the board listens on window, and would
        // delete its selection on Backspace, clear it on Escape, or start a pan on Space
        e.stopPropagation();
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        if (busy) abort.current?.abort();
        else close();
      }}
      style={{
        ...surface,
        ...placed,
        // under the toolbar (30), whose menus open over it
        zIndex: 25,
        width: `min(${widthOn(docked.edge)}px, calc(100vw - ${2 * DOCK_MARGIN}px))`,
        boxSizing: "border-box",
        padding: 8,
        borderRadius: 12,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        fontSize: 13,
      }}
    >
      <header style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button
          type="button"
          aria-label="Move the AI panel: drag it to any edge, or press an arrow key"
          title="Drag to move the panel"
          {...grip}
          style={{
            display: "flex",
            padding: 2,
            background: "transparent",
            border: "none",
            color: palette.panelMuted,
            cursor: dragging ? "grabbing" : "grab",
            touchAction: "none",
          }}
        >
          <GripVertical size={16} />
        </button>
        <Sparkles size={16} aria-hidden color={palette.accent} />
        <strong>{mode === "tidy" ? `Tidy ${count(selectionCount, "shape")}` : "Draw"}</strong>
        <span
          style={{ flex: 1, minWidth: 0, fontSize: 12, color: palette.panelMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {using}
        </span>
        <button type="button" onClick={close} aria-label="Close" title="Close (Esc)" style={quiet}>
          <X size={16} />
        </button>
      </header>

      {noKey ? (
        <p style={{ margin: 0, padding: "4px 2px 6px", color: palette.panelMuted }}>
          ChalkLine AI uses your own API key. Add one from the{" "}
          <a ref={keyLink} href="/dashboard" style={{ color: palette.accent }}>
            dashboard
          </a>
          : your account → AI keys.
        </p>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
            <textarea
              ref={field}
              aria-label={mode === "tidy" ? "How to tidy the selected shapes" : "What to draw"}
              value={text}
              maxLength={MAX_LENGTH}
              rows={2}
              placeholder={mode === "tidy" ? "How should they line up? Enter alone just tidies them" : "Describe a diagram to draw"}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              style={{
                flex: 1,
                resize: "none",
                boxSizing: "border-box",
                padding: 8,
                border: `1px solid ${palette.panelBorder}`,
                borderRadius: 8,
                background: "transparent",
                color: palette.panelText,
                font: "inherit",
                fontSize: 14,
                lineHeight: 1.4,
              }}
            />
            {/* never swapped for Cancel: a late click on Cancel would land on it and send again */}
            <button
              type="button"
              onClick={() => void send()}
              disabled={!canSend}
              aria-label={mode === "tidy" ? "Tidy" : "Draw"}
              title="Send (Enter)"
              style={{
                display: "grid",
                placeItems: "center",
                width: 36,
                height: 36,
                border: "none",
                borderRadius: 999,
                background: palette.accent,
                color: "#fff",
                opacity: canSend ? 1 : 0.4,
                cursor: canSend ? "pointer" : "default",
              }}
            >
              {busy ? <Loader2 size={18} aria-hidden className="motion-safe:animate-spin" /> : <ArrowUp size={18} />}
            </button>
          </div>

          <p
            role="status"
            aria-live="polite"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              minHeight: 18,
              margin: 0,
              paddingLeft: 2,
              fontSize: 12,
              color: status.kind === "error" ? palette.colors.red : palette.panelMuted,
            }}
          >
            {status.kind === "busy" && (
              <>
                Asking ChalkLine AI…
                <button
                  type="button"
                  style={link}
                  onClick={() => {
                    abort.current?.abort();
                    field.current?.focus();
                  }}
                >
                  Cancel
                </button>
              </>
            )}
            {status.kind === "error" && status.message}
            {status.kind === "done" && (
              <>
                {status.message}
                {status.undoId && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      style={link}
                      onClick={() => {
                        const undone = game.undoGeneration(status.undoId!);
                        setStatus({ kind: "done", message: undone ? "Undone" : "Nothing left to undo", undoId: null });
                        field.current?.focus();
                      }}
                    >
                      Undo
                    </button>
                  </>
                )}
              </>
            )}
            {status.kind === "idle" && text.length > MAX_LENGTH - 100 && `${text.length} / ${MAX_LENGTH}`}
          </p>
        </>
      )}
    </section>
  );
}
