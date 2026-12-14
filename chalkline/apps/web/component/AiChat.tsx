"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Loader2, Square, Volume2 } from "lucide-react";
import type { Game } from "@/draw/Game";
import { aiAsk, clearChat, getChat, type AskKind, type ChatMessage } from "@/draw/http";
import type { Palette } from "@/draw/theme";
import { errorMessage } from "@/lib/errors";
import { currentReading, speaker, subscribeReading } from "@/lib/speak";
import { ConfirmDialog } from "./ConfirmDialog";
import { linkStyle, MAX_PROMPT, pillStyle, PromptBox } from "./PromptBox";

type Line = Pick<ChatMessage, "role" | "text">;

/** A summary asked for from outside the chat (the changes note): its question, and the shapes it's about. */
export type AiRequest = { id: number; question: string; focus: string[] };

// the buttons, and the line each puts in the chat: of the board, or of the selection
const REVIEWS = [
  { kind: "summary", label: "Summarise", line: ["Summarise this board", "Summarise the selection"] },
  { kind: "critique", label: "Critique", line: ["Critique this board", "Critique the selection"] },
] as const;

/** Stops an answer that's being read aloud, and no other reading. */
const stopAnswer = () => void (speaker()?.current()?.key.startsWith("answer:") && speaker()?.stop());

/**
 * Ask about the board: your own chat with the AI, which nobody else on the
 * board sees. Each question goes with the board as this browser reads it,
 * the selection marked as what it's about.
 */
export function AiChat({
  game,
  roomId,
  palette,
  selectionCount,
  request,
  onRequestTaken,
}: {
  game: Game;
  roomId: string;
  palette: Palette;
  selectionCount: number;
  request?: AiRequest | null;
  onRequestTaken?: () => void;
}) {
  // null until the history has loaded
  const [messages, setMessages] = useState<Line[] | null>(null);
  const [text, setText] = useState("");
  // the question waiting for its answer, and the answer so far
  const [asking, setAsking] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const taken = useRef<number | null>(null);

  useEffect(() => {
    field.current?.focus();
    let cancelled = false;
    getChat(roomId)
      .then((history) => !cancelled && setMessages(history))
      .catch((err) => {
        if (cancelled) return;
        setMessages([]);
        setError(errorMessage(err, "Could not load your chat"));
      });
    return () => {
      cancelled = true;
      abort.current?.abort();
    };
  }, [roomId]);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [messages, asking, answer]);

  // an answer read aloud is named by its place in the chat; closing the chat stops it
  const reading = useSyncExternalStore(subscribeReading, currentReading, () => null);
  useEffect(() => stopAnswer, []);
  function readAnswer(key: string, answer: string) {
    if (reading?.key === key) return speaker()?.stop();
    // a list's dashes aren't words
    speaker()?.read(key, answer.split("\n").map((line) => line.replace(/^\s*[-*•]\s+/, "").trim()).filter(Boolean));
  }

  const ready = messages !== null && asking === null;
  const canSend = ready && text.trim() !== "";

  // a request from outside runs once the chat is ready for it
  useEffect(() => {
    if (!request || !ready || taken.current === request.id) return;
    taken.current = request.id;
    onRequestTaken?.();
    void ask("summary", request);
    // ask is a fresh function each render; `taken` keeps this to once per request
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, ready]);

  async function ask(kind: AskKind = "ask", request?: AiRequest) {
    const typed = kind === "ask";
    if (typed ? !canSend : !ready) return;
    field.current?.focus();
    const review = REVIEWS.find((r) => r.kind === kind);
    const question = request?.question ?? (review ? review.line[selectionCount > 0 ? 1 : 0] : text.trim());
    const board = game.boardDigest(request ? new Set(request.focus) : undefined);
    const controller = new AbortController();
    abort.current = controller;
    setAsking(question);
    setAnswer("");
    setError(null);
    if (typed) setText("");
    let said = "";
    const keep = (text: string) => setMessages((m) => [...(m ?? []), { role: "user", text: question }, { role: "assistant", text }]);
    try {
      await aiAsk(roomId, { question, board, kind }, (piece) => setAnswer((said += piece)), controller.signal);
      keep(said.trim());
    } catch (err) {
      const stopped = controller.signal.aborted;
      // stopped partway: the server keeps what arrived, marked, and so does the chat
      if (stopped && said.trim()) keep(`${said.trim()} (stopped)`);
      else {
        // not answered, so not kept: a typed question goes back in the box to try again
        if (typed) setText((current) => current || question);
        if (!stopped) setError(errorMessage(err, "Could not reach ChalkLine AI"));
      }
    } finally {
      setAsking(null);
      setAnswer("");
      abort.current = null;
    }
  }

  function closeConfirm() {
    setConfirming(false);
    field.current?.focus();
  }

  async function clear() {
    closeConfirm();
    stopAnswer();
    try {
      await clearChat(roomId);
      setMessages([]);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, "Could not clear your chat"));
    }
  }

  const link = linkStyle(palette);
  return (
    <div
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
      onKeyDown={(e) => {
        // Escape while an answer is coming stops it; otherwise it closes the panel
        if (e.key !== "Escape" || asking === null) return;
        e.stopPropagation();
        abort.current?.abort();
      }}
    >
      {messages === null ? (
        <p style={{ display: "flex", alignItems: "center", gap: 6, margin: 0, padding: "4px 2px", color: palette.panelMuted }}>
          <Loader2 size={14} aria-hidden className="motion-safe:animate-spin" />
          Loading your chat…
        </p>
      ) : (
        <div
          ref={log}
          role="log"
          aria-label="Your chat about this board"
          // read out once the answer is whole, not word by word
          aria-busy={asking !== null}
          style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: "calc(60vh - 120px)", overflowY: "auto" }}
        >
          {messages.length === 0 && asking === null && (
            <p style={{ margin: 0, padding: "4px 2px", color: palette.panelMuted }}>
              Ask about what&apos;s on this board{selectionCount > 0 ? ", the selected shapes first" : ""}. Only you see this chat.
            </p>
          )}
          {[...messages, ...(asking === null ? [] : [{ role: "user" as const, text: asking }, ...(answer ? [{ role: "assistant" as const, text: answer }] : [])])].map((m, i) => (
            <div
              key={i}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                maxWidth: "85%",
                padding: "6px 10px",
                borderRadius: 10,
                background: m.role === "user" ? `color-mix(in oklab, ${palette.accent} 16%, transparent)` : "transparent",
                border: m.role === "user" ? "1px solid transparent" : `1px solid ${palette.panelBorder}`,
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                lineHeight: 1.45,
              }}
            >
              <span className="sr-only">{m.role === "user" ? "You: " : "ChalkLine AI: "}</span>
              {m.text}
              {/* not while the answer is still arriving */}
              {m.role === "assistant" && i < messages.length && speaker() && (
                <button
                  type="button"
                  onClick={() => readAnswer(`answer:${i}`, m.text)}
                  aria-label={reading?.key === `answer:${i}` ? "Stop reading" : "Read this answer aloud"}
                  title={reading?.key === `answer:${i}` ? "Stop reading" : "Read this answer aloud"}
                  aria-pressed={reading?.key === `answer:${i}`}
                  style={{
                    marginLeft: 6,
                    padding: 2,
                    border: "none",
                    background: "none",
                    color: reading?.key === `answer:${i}` ? palette.accent : palette.panelMuted,
                    cursor: "pointer",
                    verticalAlign: "middle",
                    lineHeight: 0,
                  }}
                >
                  {reading?.key === `answer:${i}` ? <Square size={13} /> : <Volume2 size={13} />}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 6 }}>
        {REVIEWS.map((r) => (
          <button
            key={r.kind}
            type="button"
            disabled={!ready}
            onClick={() => void ask(r.kind)}
            style={pillStyle(palette, ready)}
          >
            {r.label}
            {selectionCount > 0 ? " selection" : ""}
          </button>
        ))}
      </div>

      <PromptBox
        field={field}
        value={text}
        onChange={setText}
        onSend={() => void ask()}
        canSend={canSend}
        busy={asking !== null}
        label="Your question about the board"
        sendLabel="Ask"
        placeholder={selectionCount > 0 ? "Ask about the selected shapes" : "Ask about this board"}
        palette={palette}
      />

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
          color: error ? palette.colors.red : palette.panelMuted,
        }}
      >
        {asking !== null ? (
          <>
            {answer ? "Answering…" : "Thinking…"}
            <button
              type="button"
              style={link}
              onClick={() => {
                abort.current?.abort();
                field.current?.focus();
              }}
            >
              Stop
            </button>
          </>
        ) : (
          (error ?? (text.length > MAX_PROMPT - 100 ? `${text.length} / ${MAX_PROMPT}` : null))
        )}
        {messages !== null && messages.length > 0 && asking === null && (
          <button type="button" style={{ ...link, marginLeft: "auto", color: palette.panelMuted }} onClick={() => setConfirming(true)}>
            Clear chat
          </button>
        )}
      </p>

      {confirming &&
        createPortal(
          // out of the panel, whose blur would trap the dialog's fixed scrim; its keys stay here, so
          // Backspace can't reach the board, and Escape (stopped before ConfirmDialog hears it) cancels
          <div
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") closeConfirm();
            }}
          >
            <ConfirmDialog
              title="Clear your chat?"
              message="Your questions and answers on this board are deleted. Nobody else's chat changes. This can't be undone."
              confirmLabel="Clear chat"
              onConfirm={() => void clear()}
              onCancel={closeConfirm}
            />
          </div>,
          document.body
        )}
    </div>
  );
}
