"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Check, Loader2, Square, Volume2 } from "lucide-react";
import type { Palette } from "@/draw/theme";
import { currentReading, speaker, subscribeReading } from "@/lib/speak";
import { linkStyle } from "./PromptBox";

/** A summary asked for from outside the chat (the changes note): its question, and the shapes it's about. */
export type AiRequest = { id: number; question: string; focus: string[] };

/**
 * One line of the chat. Questions and answers are saved with your chat; a
 * done line - what a drawing or another change to the board did - lasts only
 * while the page is open, with the Undo that takes the change back.
 */
export type Line = { role: "user" | "assistant" | "done"; text: string; undoId?: string };

/** Stops an answer that's being read aloud, and no other reading. */
export const stopAnswer = () => void (speaker()?.current()?.key.startsWith("answer:") && speaker()?.stop());

/**
 * The chat in the AI panel, which nobody else on the board sees: what you
 * asked for, each answer, and what each change to the board did.
 */
export function AiChat({
  lines,
  asking,
  answer,
  selectionCount,
  palette,
  canUndo,
  onUndo,
}: {
  /** null until the saved chat has loaded */
  lines: Line[] | null;
  /** what is being asked for right now, and the answer so far */
  asking: string | null;
  answer: string;
  selectionCount: number;
  palette: Palette;
  canUndo: (undoId: string) => boolean;
  onUndo: (index: number) => void;
}) {
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [lines, asking, answer]);

  // an answer read aloud is named by its place in the chat; closing the chat stops it
  const reading = useSyncExternalStore(subscribeReading, currentReading, () => null);
  useEffect(() => stopAnswer, []);
  function readAnswer(key: string, answer: string) {
    if (reading?.key === key) return speaker()?.stop();
    // a list's dashes aren't words
    speaker()?.read(key, answer.split("\n").map((line) => line.replace(/^\s*[-*•]\s+/, "").trim()).filter(Boolean));
  }

  if (lines === null) {
    return (
      <p style={{ display: "flex", alignItems: "center", gap: 6, margin: 0, padding: "4px 2px", color: palette.panelMuted }}>
        <Loader2 size={14} aria-hidden className="motion-safe:animate-spin" />
        Loading your chat…
      </p>
    );
  }

  const link = linkStyle(palette);
  const shown: Line[] = [...lines, ...(asking === null ? [] : [{ role: "user" as const, text: asking }, ...(answer ? [{ role: "assistant" as const, text: answer }] : [])])];
  return (
    <div
      ref={log}
      role="log"
      aria-label="Your chat with ChalkLine AI"
      // read out once the answer is whole, not word by word
      aria-busy={asking !== null}
      style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: "calc(60vh - 120px)", overflowY: "auto" }}
    >
      {shown.length === 0 && (
        <p style={{ margin: 0, padding: "4px 2px", color: palette.panelMuted }}>
          Ask about what&apos;s on this board{selectionCount > 0 ? ", the selected shapes first" : ""}, or describe something to draw. Only you see this chat.
        </p>
      )}
      {shown.map((m, i) =>
        m.role === "done" ? (
          <p key={i} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, margin: 0, padding: "0 2px", fontSize: 12, color: palette.panelMuted }}>
            <Check size={13} aria-hidden color={palette.accent} />
            {/* each in its own box: the gap spaces them, and runs of bare text would share one */}
            <span>{m.text}</span>
            {m.undoId && canUndo(m.undoId) && (
              <>
                <span aria-hidden>·</span>
                <button type="button" style={link} onClick={() => onUndo(i)}>
                  Undo
                </button>
              </>
            )}
          </p>
        ) : (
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
            {m.role === "assistant" && i < lines.length && speaker() && (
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
        )
      )}
    </div>
  );
}
