"use client";
import React, { useEffect, useRef } from "react";
import { useTheme } from "./ThemeProvider";
import { THEMES } from "@/draw/theme";

/**
 * A board written out as text (Mermaid, PlantUML) to copy or download, with
 * what it couldn't hold. Looks like ConfirmDialog. Keys pressed in it stop
 * there, so Backspace can't delete the selection behind it.
 */
export function ExportTextDialog({
  title,
  subtitle,
  text,
  leftOut,
  fileName,
  onNotice,
  onClose,
}: {
  title: string;
  subtitle: string;
  text: string;
  leftOut: string[];
  /** with its extension */
  fileName: string;
  onNotice: (message: string, tone: "error" | "info" | "success") => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const palette = THEMES[theme];
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textRef.current?.focus();
    textRef.current?.select();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      onNotice("Copied", "success");
    } catch {
      // no clipboard outside a secure origin, or without permission: leave it selected to copy by hand
      textRef.current?.focus();
      textRef.current?.select();
      onNotice("Couldn't reach the clipboard. The text is selected: copy it from there", "info");
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <div
      className="confirm-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        // focusable, so a click on its words keeps keys inside it rather than on the board
        tabIndex={-1}
        className="confirm-dialog"
        style={
          {
            width: "min(640px, 100%)",
            outline: "none",
            "--confirm-accent": palette.colors.blue,
            "--confirm-surface": `color-mix(in oklab, ${palette.panelText} 4%, ${palette.canvas})`,
            "--confirm-border": palette.panelBorder,
            "--confirm-text": palette.panelText,
            "--confirm-muted": palette.panelMuted,
          } as React.CSSProperties
        }
      >
        <h2 id="export-title" className="confirm-title" style={{ marginTop: 0 }}>
          {title}
        </h2>
        <p className="confirm-message">{subtitle}</p>
        <textarea
          ref={textRef}
          readOnly
          value={text}
          spellCheck={false}
          aria-label={`${title} text`}
          rows={14}
          style={{
            display: "block",
            width: "100%",
            marginTop: 16,
            padding: 12,
            boxSizing: "border-box",
            resize: "vertical",
            border: `1px solid ${palette.panelBorder}`,
            borderRadius: 10,
            background: palette.canvas,
            color: palette.panelText,
            font: '13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
            whiteSpace: "pre",
          }}
        />
        {leftOut.length > 0 && <p className="confirm-message">Left out: {leftOut.join(", ")}.</p>}
        <div className="confirm-actions">
          <button type="button" className="confirm-btn" onClick={onClose}>
            Close
          </button>
          <button type="button" className="confirm-btn" onClick={download}>
            Download
          </button>
          <button type="button" className="confirm-btn confirm-btn--primary" onClick={copy}>
            Copy
          </button>
        </div>
      </div>
    </div>
  );
}
