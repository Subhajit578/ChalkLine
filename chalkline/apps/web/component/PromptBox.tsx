"use client";
import type { CSSProperties, Ref } from "react";
import { ArrowUp, Loader2 } from "lucide-react";
import type { Palette } from "@/draw/theme";

/** the same cap as MAX_AI_PROMPT in @repo/common/types, which the server enforces */
export const MAX_PROMPT = 1000;

/** A button that reads as a link, for Cancel, Undo and the like beside a status. */
export const linkStyle = (palette: Palette): CSSProperties => ({
  padding: 0,
  border: "none",
  background: "none",
  color: palette.accent,
  font: "inherit",
  textDecoration: "underline",
  cursor: "pointer",
});

/** A small rounded button for a one-click AI action, such as Summarise or Fix spelling. */
export const pillStyle = (palette: Palette, enabled: boolean): CSSProperties => ({
  padding: "2px 10px",
  border: `1px solid ${palette.panelBorder}`,
  borderRadius: 999,
  background: "transparent",
  color: palette.panelText,
  font: "inherit",
  fontSize: 12,
  opacity: enabled ? 1 : 0.4,
  cursor: enabled ? "pointer" : "default",
});

/** The AI panel's text box and Send button: Enter sends, Shift+Enter is a new line. */
export function PromptBox({
  field,
  value,
  onChange,
  onSend,
  canSend,
  busy,
  label,
  sendLabel,
  placeholder,
  palette,
  sendInk = "#fff",
}: {
  field: Ref<HTMLTextAreaElement>;
  value: string;
  onChange: (text: string) => void;
  onSend: () => void;
  canSend: boolean;
  busy: boolean;
  label: string;
  sendLabel: string;
  placeholder: string;
  palette: Palette;
  /** the arrow on the Send button, readable on the accent */
  sendInk?: string;
}) {
  return (
    // one rounded box with Send inside it; its border lights up while the text is focused
    <div
      className="prompt-pill"
      style={{
        display: "flex",
        gap: 6,
        alignItems: "flex-end",
        padding: "5px 5px 5px 14px",
        border: `1px solid ${palette.panelBorder}`,
        borderRadius: 24,
        background: palette.panel,
        ["--prompt-ring" as string]: palette.accent,
      }}
    >
      <textarea
        ref={field}
        aria-label={label}
        value={value}
        maxLength={MAX_PROMPT}
        rows={1}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSend();
          }
        }}
        style={{
          flex: 1,
          resize: "none",
          boxSizing: "border-box",
          alignSelf: "center",
          // grows with the text (and the placeholder) up to five lines, then scrolls
          // React's style types don't know field-sizing yet
          ...({ fieldSizing: "content" } as CSSProperties),
          maxHeight: "calc(5 * 1.4em + 12px)",
          padding: "6px 0",
          border: "none",
          outline: "none",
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
        onClick={onSend}
        disabled={!canSend}
        aria-label={sendLabel}
        title="Send (Enter)"
        style={{
          display: "grid",
          placeItems: "center",
          flexShrink: 0,
          width: 34,
          height: 34,
          border: "none",
          borderRadius: 999,
          background: palette.accent,
          color: sendInk,
          opacity: canSend ? 1 : 0.4,
          cursor: canSend ? "pointer" : "default",
        }}
      >
        {busy ? <Loader2 size={18} aria-hidden className="motion-safe:animate-spin" /> : <ArrowUp size={18} />}
      </button>
    </div>
  );
}
