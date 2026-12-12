"use client" 
import { Point, LINE_HEIGHT } from "@/draw/renderer";
import { useEffect, useRef, type KeyboardEvent } from "react";
export default function TextOverlay( {
    at, width, color, fontSize, fontFamily, initialValue, onCommit, onCancel
}: {
    at: Point; 
    /** set for a box's or circle's words: `at` is then their centre, and lines wrap, centred, at this width */
    width?: number;
    color: string;
    fontSize: number;
    fontFamily: string;
    initialValue?: string;
    onCommit: (value: string) => void;
    onCancel: () => void
}) {
    const textBox = useRef<HTMLTextAreaElement>(null);
    const finished = useRef(false);
    const height = useRef(fontSize * LINE_HEIGHT);
    const fit = () => {
        const el = textBox.current;
        if (!el) return;
        el.style.height = "0px";
        if (width === undefined) {
          el.style.width = "0px";
          el.style.width = `${el.scrollWidth + 2}px`; // +2 leaves room for the caret
        }
        height.current = el.scrollHeight;
        el.style.height = `${el.scrollHeight}px`;
        // a shape's words grow from their middle, as they are painted
        if (width !== undefined) el.style.top = `${at.y - el.scrollHeight / 2}px`;
      };
    useEffect(() => {
      const el = textBox.current;
      el?.focus()
      fit();
      el?.setSelectionRange(el.value.length, el.value.length);
    }, []); 
    // a zoom mid-edit changes the size: measure again, or the words are cut off
    useEffect(() => fit(), [fontSize, width]);
    const finish = (commit: boolean) => {
        if(finished.current) return;
        finished.current = true;
        const value  = textBox.current?.value ?? ""
        if(commit) onCommit(value)
        else onCancel();
    }; 
    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        e.stopPropagation();
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      };
      return (
        <textarea
          ref={textBox}
          rows={1}
          defaultValue={initialValue}
          wrap={width === undefined ? "off" : "soft"}
          spellCheck={false}
          onInput={fit}
          onKeyDown={handleKeyDown}
          onBlur={() => finish(true)}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "absolute",
            left: width === undefined ? at.x : at.x - width / 2,
            top: width === undefined ? at.y : at.y - height.current / 2,
            width,
            textAlign: width === undefined ? undefined : "center",
            zIndex: 10,
            minWidth: "2ch",
            margin: 0,
            padding: 0,
            border: "none",
            outline: "1px dashed rgba(128, 128, 128, 0.7)",
            outlineOffset: 2,
            background: "transparent",
            resize: "none",
            overflow: "hidden",
            whiteSpace: width === undefined ? "pre" : "pre-wrap",
            // a word wider than the shape breaks, as paint breaks it
            overflowWrap: width === undefined ? undefined : "anywhere",
            color,
            caretColor: color,
            fontSize,
            fontFamily,
            lineHeight: LINE_HEIGHT,
          }}
        />
      );
}