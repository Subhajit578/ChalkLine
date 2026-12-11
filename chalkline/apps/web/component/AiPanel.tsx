"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import axios from "axios";
import { ArrowUp, Loader2, Sparkles, X } from "lucide-react";
import type { Game } from "@/draw/Game";
import { aiDraw, aiTidy } from "@/draw/http";
import type { Palette } from "@/draw/theme";
import { listAiKeys } from "@/lib/aiKeys";
import { errorMessage } from "@/lib/errors";

/** the same cap as MAX_AI_PROMPT in @repo/common/types, which the server enforces */
const MAX_LENGTH = 1000;

const EXAMPLES = {
  draw: ["Client → API → Database, connected", "A login flow with a decision: password valid?", "A title “Ideas” with three boxes under it"],
  tidy: ["Line them up", "Space them evenly", "Make them the same size"],
};

type Status =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; message: string; undoable: boolean }
  | { kind: "error"; message: string };

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const skipped = (n: number) => (n > 0 ? ` · ${n} skipped` : "");

/**
 * Ask ChalkLine AI: with nothing selected it draws what you describe; with
 * two or more shapes selected it tidies them. Floats at the bottom of the
 * board, which stays usable underneath - you can change the selection while
 * it is open.
 */
export function AiPanel({
  game,
  roomId,
  palette,
  selectionCount,
  bottom,
  onClose,
}: {
  game: Game;
  roomId: string;
  palette: Palette;
  selectionCount: number;
  /** distance from the bottom of the window, to clear a toolbar docked there */
  bottom: number;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [using, setUsing] = useState("");
  const [noKey, setNoKey] = useState(false);
  const abort = useRef<AbortController | null>(null);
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
        const moved = game.applyTidy(ops, ids);
        setStatus(
          moved > 0
            ? { kind: "done", message: `Tidied ${count(moved, "shape")}${skipped(rejected)}`, undoable: true }
            : { kind: "done", message: "They were already tidy", undoable: false }
        );
      } else {
        const result = await aiDraw(roomId, instruction, controller.signal);
        game.applyGeneration(result);
        setStatus({ kind: "done", message: `Drew ${count(result.shapes.length, "shape")}${skipped(result.rejected)}`, undoable: true });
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
      aria-label="Ask ChalkLine AI"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        // the panel's Escape, so the board's handler on window does not also clear the selection
        e.stopPropagation();
        if (busy) abort.current?.abort();
        else close();
      }}
      style={{
        ...surface,
        position: "fixed",
        left: "50%",
        bottom,
        transform: "translateX(-50%)",
        zIndex: 25,
        width: "min(520px, calc(100vw - 32px))",
        boxSizing: "border-box",
        padding: 10,
        borderRadius: 14,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        fontSize: 13,
      }}
    >
      <header style={{ display: "flex", alignItems: "center", gap: 8, paddingLeft: 2 }}>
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

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {EXAMPLES[mode].map((example) => (
              <button
                key={example}
                type="button"
                disabled={busy}
                onClick={() => {
                  setText(example);
                  field.current?.focus();
                }}
                style={{
                  padding: "4px 10px",
                  border: `1px solid ${palette.panelBorder}`,
                  borderRadius: 999,
                  background: "transparent",
                  color: palette.panelText,
                  font: "inherit",
                  fontSize: 12,
                  cursor: busy ? "default" : "pointer",
                }}
              >
                {example}
              </button>
            ))}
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
                <button type="button" style={link} onClick={() => abort.current?.abort()}>
                  Cancel
                </button>
              </>
            )}
            {status.kind === "error" && status.message}
            {status.kind === "done" && (
              <>
                {status.message}
                {status.undoable && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      style={link}
                      onClick={() => {
                        game.undoLastGeneration();
                        setStatus({ kind: "done", message: "Undone", undoable: false });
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
