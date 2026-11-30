"use client";
import React, { useEffect, useRef } from "react";
import { AlertTriangle } from "lucide-react";
import { useTheme } from "./ThemeProvider";
import { THEMES } from "@/draw/theme";

/**
 * A modal that asks before something irreversible happens.
 *
 * Knows nothing about boards or rooms: give it words and two callbacks. It is
 * the replacement for window.confirm, which cannot be styled, cannot say what
 * will actually be lost, and blocks the whole tab while it is open.
 *
 * Render it conditionally - when it is on screen it takes focus, listens for
 * Escape, and closes on a backdrop click.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** danger paints the confirm button red; use default for harmless choices */
  tone?: "danger" | "default";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { theme } = useTheme();
  const palette = THEMES[theme];
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus lands on Cancel, not Confirm: a stray Enter should not destroy work.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const accent = tone === "danger" ? palette.colors.red : palette.colors.blue;
  const surface = `color-mix(in oklab, ${palette.panelText} 4%, ${palette.canvas})`;

  return (
    <div
      className="confirm-scrim"
      onMouseDown={(e) => {
        // only a click on the backdrop itself cancels, not one that started
        // inside the dialog and drifted out
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
        className="confirm-dialog"
        style={
          {
            "--confirm-accent": accent,
            "--confirm-surface": surface,
            "--confirm-border": palette.panelBorder,
            "--confirm-text": palette.panelText,
            "--confirm-muted": palette.panelMuted,
          } as React.CSSProperties
        }
      >
        <span className="confirm-icon" aria-hidden="true">
          <AlertTriangle size={20} />
        </span>
        <h2 id="confirm-title" className="confirm-title">
          {title}
        </h2>
        <p id="confirm-message" className="confirm-message">
          {message}
        </p>
        <div className="confirm-actions">
          <button ref={cancelRef} type="button" onClick={onCancel} className="confirm-btn">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm} className="confirm-btn confirm-btn--primary">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
