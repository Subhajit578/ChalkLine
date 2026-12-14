"use client";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import axios from "axios";
import { GripVertical, Sparkles, X } from "lucide-react";
import type { Game } from "@/draw/Game";
import { aiAnnotate, aiBrainstorm, aiDraw, aiHandwriting, aiImage, aiTidy, aiWords, imageDescription, type GenerationResult, type NoteToRead, type WordsMode } from "@/draw/http";
import { visionCopy } from "@/draw/vision";
import { notePicture } from "@/draw/exportBoard";
import { firstNotes, HANDWRITING_STROKES } from "@/draw/handwriting";
import type { Area } from "@/draw/placement";
import type { Palette } from "@/draw/theme";
import { imageKeyOf, listAiKeys } from "@/lib/aiKeys";
import { errorMessage, RequestFailed } from "@/lib/errors";
import { DOCK_MARGIN, useDock, type Dock } from "./useDock";
import { AiChat, type AiRequest } from "./AiChat";
import { linkStyle, MAX_PROMPT, pillStyle, PromptBox } from "./PromptBox";

type Tab = "draw" | "ask";
// the tab last used, and the language last translated into, while the page is open
let lastTab: Tab = "draw";
let lastLanguage = "";

const LANGUAGES = [
  "Arabic", "Bengali", "Chinese (Simplified)", "Chinese (Traditional)", "Dutch", "English", "French", "German", "Greek", "Hebrew", "Hindi",
  "Indonesian", "Italian", "Japanese", "Korean", "Polish", "Portuguese", "Russian", "Spanish", "Swedish", "Thai", "Turkish", "Ukrainian", "Vietnamese",
];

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
 * Ask ChalkLine AI. Draw: with nothing selected it draws what you describe;
 * with two or more shapes selected it tidies them. Ask: a private chat about
 * the board. Docks to any edge the way the
 * toolbar does, and keeps clear of it; the board stays usable underneath -
 * you can change the selection while it is open.
 */
export function AiPanel({
  game,
  roomId,
  palette,
  selectionCount,
  selectionKey,
  aiUndoable,
  viewport,
  avoid,
  dock,
  onDock,
  toolbar,
  onClose,
  request,
  onRequestTaken,
}: {
  game: Game;
  roomId: string;
  palette: Palette;
  selectionCount: number;
  /** changes whenever the selection does */
  selectionKey: number;
  /** AI actions this tab can take back; the toolbar's undo changes it, and the panel's Undo is checked again */
  aiUndoable: number;
  viewport: { w: number; h: number };
  /** what it must not cover: the toolbar and the top-right corner */
  avoid: Area[];
  /** where it was left last time, if it has been open before */
  dock: Dock | null;
  onDock: (dock: Dock) => void;
  /** where the toolbar is on screen, so a new drawing is not put under it */
  toolbar: Area | null;
  onClose: () => void;
  /** a summary asked for from outside (the changes note), which the Ask tab runs */
  request?: AiRequest | null;
  onRequestTaken?: () => void;
}) {
  const [tab, setTab] = useState<Tab>(() => (request ? "ask" : lastTab));
  const tabIds = useId();
  const [text, setText] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [using, setUsing] = useState("");
  // which key and model Image… will spend on, which needn't be the default one; empty until the keys have loaded
  const [imageWith, setImageWith] = useState("");
  const [noKey, setNoKey] = useState(false);
  // the language field, while Translate… has it open; the topic field, while Brainstorm… has
  const [language, setLanguage] = useState<string | null>(null);
  const [topic, setTopic] = useState<string | null>(null);
  // what Image… should make, and what Annotate… should label, while their fields are open
  const [imagePrompt, setImagePrompt] = useState<string | null>(null);
  const [labelWhat, setLabelWhat] = useState<string | null>(null);
  // the one image selected, and its description once it has one (undefined until the first lookup answers)
  const [picture, setPicture] = useState<{ hash: string; description?: string | null } | null>(null);
  // whether the selection holds pencil strokes, which Handwriting to text reads
  const [handwritten, setHandwritten] = useState(false);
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

  const pick = (next: Tab) => {
    lastTab = next;
    setTab(next);
  };

  // Ask focuses its own box
  useEffect(() => {
    if (tab === "draw") field.current?.focus();
  }, [tab]);

  useEffect(() => {
    let cancelled = false;
    listAiKeys()
      .then((keys) => {
        if (cancelled) return;
        const key = keys.find((k) => k.isDefault) ?? keys[0];
        if (!key) setNoKey(true);
        else setUsing(`${key.label} · ${key.defaultModel ?? "no model chosen"}`);
        const forImages = imageKeyOf(keys);
        setImageWith(
          forImages
            ? `Uses ${forImages.label} · ${forImages.imageModel}${forImages.id === key?.id ? "" : ", not your default key"}`
            : "No key has an Images model yet - choose one in AI keys",
        );
      })
      // the request itself will say what is wrong
      .catch(() => {});
    return () => {
      cancelled = true;
      // closing the panel mid-request cancels it, which also stops the provider call
      abort.current?.abort();
    };
  }, []);

  useEffect(() => {
    setHandwritten(game.hasHandwriting());
    const selected = game.selectedImage();
    setPicture(selected && { hash: selected.hash });
    if (!selected) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // an image just added is described in the background, so look again a few times
    const look = async (tries: number) => {
      const description = await imageDescription(selected.hash).catch(() => null);
      if (cancelled) return;
      setPicture({ hash: selected.hash, description: description || null });
      if (!description && tries > 1) timer = setTimeout(() => void look(tries - 1), 3000);
    };
    void look(4);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [game, selectionKey]);

  // no key means no text box to type in: land on the way to add one
  useEffect(() => {
    if (noKey) keyLink.current?.focus();
  }, [noKey]);

  // a request goes to Ask, or nowhere without a key
  useEffect(() => {
    if (!request) return;
    if (noKey) onRequestTaken?.();
    else {
      lastTab = "ask";
      setTab("ask");
    }
  }, [request, noKey, onRequestTaken]);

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
        const { message, undoId } = place(await aiDraw(roomId, instruction, controller.signal));
        setStatus({ kind: "done", message, undoId });
      }
      lastSent.current = sent;
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  /** A drawing put on the board beside what's there, in the part of the screen the panel and toolbar leave free, and what to say about it. */
  function place(result: GenerationResult, anchor?: { id: string; x: number; y: number }) {
    const covered = [panel.current?.getBoundingClientRect(), toolbar].filter((area): area is Area => area != null);
    const { count: drawn, undoId } = game.applyGeneration(result, covered, anchor);
    // notes and labels are the tinted boxes, counted as such however they were asked for
    const notes = result.shapes.filter((s) => s.type === "rect" && s.fill === "solid").length;
    const what =
      result.diagram === "image" ? "Added an image"
      : result.diagram === "annotations" ? `Labelled ${count(notes, "part")}`
      : result.diagram === "sticky_notes" ? `Added ${count(notes, "note")}`
      : `Drew ${count(drawn, "shape")}`;
    return { message: `${what}${skipped(result.rejected)}`, undoId };
  }

  /** Brainstorm: sticky notes about the board, the selection marked as what they're about, on the topic typed. */
  async function brainstorm(about: string) {
    if (busy || noKey) return;
    field.current?.focus();
    const board = game.boardDigest();
    if (!about && board.nodes.length + board.sequences.length + board.words.length === 0) {
      setStatus({ kind: "done", message: "Say what to brainstorm about, or draw something first", undoId: null });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      const { message, undoId } = place(await aiBrainstorm(roomId, about, board, controller.signal));
      setStatus({ kind: "done", message, undoId });
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  /** Image…: a picture made from words with your key's Images model, placed like a drawing. */
  async function makeImage(prompt: string) {
    if (busy || noKey) return;
    field.current?.focus();
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      const { message, undoId } = place(await aiImage(roomId, prompt, controller.signal));
      setStatus({ kind: "done", message, undoId });
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  /** Annotate…: labels for the selected image's parts beside it, each with an arrow, from a copy at a size models read whole. */
  async function annotate(what: string) {
    if (busy || noKey) return;
    field.current?.focus();
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      const target = await game.annotateTarget();
      if (!target) throw new RequestFailed("That image couldn't be loaded, so it can't be annotated");
      const copy = await visionCopy(target.bitmap).catch(() => {
        throw new RequestFailed("This browser couldn't prepare that image");
      });
      const result = await aiAnnotate(roomId, what, copy, target.box, target.taken, controller.signal);
      const { message, undoId } = place(result, { id: target.id, x: target.box.x, y: target.box.y });
      setStatus({ kind: "done", message, undoId });
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  /** Handwriting to text: each selected note read from a picture of its strokes alone, and typed where it was in their place. */
  async function handwriting() {
    if (busy || noKey) return;
    field.current?.focus();
    const all = game.handwritingNotes();
    const notes = firstNotes(all);
    if (notes.length === 0) {
      const message = all[0]
        ? `That note has ${all[0].strokes.length} strokes, more than can be typed out at once (${HANDWRITING_STROKES}) - select part of it`
        : "No handwriting in the selection";
      setStatus({ kind: "done", message, undoId: null });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      const sent: NoteToRead[] = [];
      for (const { strokes, box, color } of notes) {
        const image = await notePicture(strokes).catch(() => {
          throw new RequestFailed("This browser couldn't prepare that handwriting");
        });
        sent.push({ image, box, color });
      }
      const result = await aiHandwriting(roomId, sent, controller.signal);
      const { count: typed, undoId } = game.applyHandwriting(result, notes);
      const blank = notes.length - result.shapes.length;
      const changed = result.shapes.length - typed;
      const message = [
        typed > 0 ? `Read ${count(typed, "note")}` : "Nothing was replaced",
        blank > 0 && `${blank} had no words`,
        changed > 0 && `${changed} changed meanwhile`,
        all.length > notes.length && `did ${notes.length} of ${all.length} - press again for the rest`,
      ];
      setStatus({ kind: "done", message: message.filter(Boolean).join(" · "), undoId });
    } catch (err) {
      setStatus(axios.isCancel(err) ? { kind: "idle" } : { kind: "error", message: errorMessage(err, "Could not reach ChalkLine AI") });
    } finally {
      game.setAiBusy(false);
      abort.current = null;
    }
  }

  /** Fix spelling or Translate: the words on the selection, or else the board, changed in place for everyone. */
  async function words(wordsMode: WordsMode, into?: string) {
    if (busy || noKey) return;
    // the button is disabled while this runs, which would drop focus onto the board
    field.current?.focus();
    const { items, total } = game.wordsTarget();
    const where = selectionCount > 0 ? "in the selection" : "on the board";
    if (items.length === 0) {
      setStatus({ kind: "done", message: `No words ${where} to ${wordsMode === "spelling" ? "check" : "translate"}`, undoId: null });
      return;
    }
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: "busy" });
    game.setAiBusy(true);
    try {
      const { changes, skipped: unanswered } = await aiWords(roomId, { mode: wordsMode, language: into, items }, controller.signal);
      const { count: changed, undoId } = game.applyWords(changes, new Map(items.map((i) => [i.id, i.text])));
      const done =
        wordsMode === "spelling"
          ? changed > 0 ? `Fixed ${count(changed, "shape")}` : "No spelling mistakes found"
          : changed > 0 ? `Translated ${count(changed, "shape")} into ${into}` : `Nothing needed translating into ${into}`;
      const rest = total > items.length ? ` · did ${items.length} of ${total} - select the rest to do them` : "";
      setStatus({ kind: "done", message: `${done}${skipped(unanswered)}${rest}`, undoId });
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
  const link = linkStyle(palette);
  // Translate's language and Brainstorm's topic, typed in place of their button
  const fieldStyle: CSSProperties = {
    flex: 1,
    minWidth: 0,
    padding: "2px 10px",
    border: `1px solid ${palette.accent}`,
    borderRadius: 999,
    background: "transparent",
    color: palette.panelText,
    font: "inherit",
    fontSize: 12,
  };
  const tabStyle = (on: boolean): CSSProperties => ({
    padding: "2px 8px",
    border: "none",
    borderRadius: 6,
    background: on ? `color-mix(in oklab, ${palette.accent} 16%, transparent)` : "transparent",
    color: on ? palette.panelText : palette.panelMuted,
    font: "inherit",
    fontWeight: on ? 600 : 400,
    cursor: "pointer",
  });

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
        <div role="tablist" aria-label="ChalkLine AI" style={{ display: "flex", gap: 2 }}>
          {(["draw", "ask"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`${tabIds}-${t}`}
              aria-selected={tab === t}
              aria-controls={`${tabIds}-panel`}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => pick(t)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                pick(t === "draw" ? "ask" : "draw");
              }}
              style={tabStyle(tab === t)}
            >
              {t === "ask" ? "Ask" : mode === "tidy" ? `Tidy ${count(selectionCount, "shape")}` : "Draw"}
            </button>
          ))}
        </div>
        <span
          style={{ flex: 1, minWidth: 0, fontSize: 12, color: palette.panelMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {using}
        </span>
        <button type="button" onClick={close} aria-label="Close" title="Close (Esc)" style={quiet}>
          <X size={16} />
        </button>
      </header>

      <div role="tabpanel" id={`${tabIds}-panel`} aria-labelledby={`${tabIds}-${tab}`} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {noKey ? (
          <p style={{ margin: 0, padding: "4px 2px 6px", color: palette.panelMuted }}>
            ChalkLine AI uses your own API key. Add one from the{" "}
            <a ref={keyLink} href="/dashboard" style={{ color: palette.accent }}>
              dashboard
            </a>
            : your account → AI keys.
          </p>
        ) : tab === "ask" ? (
          <AiChat game={game} roomId={roomId} palette={palette} selectionCount={selectionCount} request={request} onRequestTaken={onRequestTaken} />
        ) : (
          <>
            <PromptBox
              field={field}
              value={text}
              onChange={setText}
              onSend={() => void send()}
              canSend={canSend}
              busy={busy}
              label={mode === "tidy" ? "How to tidy the selected shapes" : "What to draw"}
              sendLabel={mode === "tidy" ? "Tidy" : "Draw"}
              placeholder={mode === "tidy" ? "How should they line up? Enter alone just tidies them" : "Describe a diagram, screen or brainstorm"}
              palette={palette}
            />

            {picture && picture.description !== undefined && (
              <p style={{ margin: 0, paddingLeft: 2, fontSize: 12, color: palette.panelMuted, overflowWrap: "anywhere" }}>
                {picture.description ? `This image: ${picture.description}` : "This image isn't described yet."}
              </p>
            )}

            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <button
                type="button"
                disabled={busy}
                onClick={() => void words("spelling")}
                title={`Fix the spelling of the words ${selectionCount > 0 ? "in the selection" : "on the board"}`}
                style={pillStyle(palette, !busy)}
              >
                Fix spelling
              </button>
              {language === null ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setTopic(null);
                    setImagePrompt(null);
                    setLabelWhat(null);
                    setLanguage(lastLanguage);
                  }}
                  title={`Translate the words ${selectionCount > 0 ? "in the selection" : "on the board"}`}
                  style={pillStyle(palette, !busy)}
                >
                  Translate…
                </button>
              ) : (
                <input
                  autoFocus
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  onBlur={() => setLanguage((current) => (current?.trim() ? current : null))}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") {
                      // closes the field, not the panel
                      e.stopPropagation();
                      setLanguage(null);
                      field.current?.focus();
                    } else if (e.key === "Enter" && language.trim().length >= 2) {
                      e.preventDefault();
                      lastLanguage = language.trim();
                      setLanguage(null);
                      void words("translate", lastLanguage);
                    }
                  }}
                  list={`${tabIds}-languages`}
                  maxLength={40}
                  aria-label="Language to translate into, then Enter"
                  placeholder="Into which language? Enter"
                  style={fieldStyle}
                />
              )}
              {topic === null ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLanguage(null);
                    setImagePrompt(null);
                    setLabelWhat(null);
                    setTopic("");
                  }}
                  title={`Sticky notes about ${selectionCount > 0 ? "the selection" : "the board"}`}
                  style={pillStyle(palette, !busy)}
                >
                  Brainstorm…
                </button>
              ) : (
                <input
                  autoFocus
                  value={topic}
                  onChange={(e) => setTopic(e.target.value)}
                  onBlur={() => setTopic((current) => (current?.trim() ? current : null))}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Escape") {
                      // closes the field, not the panel
                      e.stopPropagation();
                      setTopic(null);
                      field.current?.focus();
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const about = topic.trim();
                      setTopic(null);
                      void brainstorm(about);
                    }
                  }}
                  maxLength={MAX_PROMPT}
                  aria-label="What to brainstorm about, then Enter; Enter alone brainstorms about the board"
                  placeholder="About what? Enter"
                  style={fieldStyle}
                />
              )}
              {imagePrompt === null ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setLanguage(null);
                    setTopic(null);
                    setLabelWhat(null);
                    setImagePrompt("");
                  }}
                  title={imageWith ? `An image made from words. ${imageWith}` : "An image made from words, with your key's Images model"}
                  style={pillStyle(palette, !busy)}
                >
                  Image…
                </button>
              ) : (
                <>
                  <input
                    autoFocus
                    aria-describedby={imageWith ? `${tabIds}-image-with` : undefined}
                    value={imagePrompt}
                    onChange={(e) => setImagePrompt(e.target.value)}
                    onBlur={() => setImagePrompt((current) => (current?.trim() ? current : null))}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") {
                        // closes the field, not the panel
                        e.stopPropagation();
                        setImagePrompt(null);
                        field.current?.focus();
                      } else if (e.key === "Enter" && imagePrompt.trim()) {
                        e.preventDefault();
                        const prompt = imagePrompt.trim();
                        setImagePrompt(null);
                        void makeImage(prompt);
                      }
                    }}
                    maxLength={MAX_PROMPT}
                    aria-label="What image to make, then Enter"
                    placeholder="An image of what? Enter"
                    style={fieldStyle}
                  />
                  {imageWith && (
                    <span id={`${tabIds}-image-with`} style={{ fontSize: 12, color: palette.panelMuted }}>
                      {imageWith}
                    </span>
                  )}
                </>
              )}
              {picture &&
                (labelWhat === null ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setLanguage(null);
                      setTopic(null);
                      setImagePrompt(null);
                      setLabelWhat("");
                    }}
                    title="Labels for this image's parts, with arrows"
                    style={pillStyle(palette, !busy)}
                  >
                    Annotate…
                  </button>
                ) : (
                  <input
                    autoFocus
                    value={labelWhat}
                    onChange={(e) => setLabelWhat(e.target.value)}
                    onBlur={() => setLabelWhat((current) => (current?.trim() ? current : null))}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing) return;
                      if (e.key === "Escape") {
                        // closes the field, not the panel
                        e.stopPropagation();
                        setLabelWhat(null);
                        field.current?.focus();
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        const what = labelWhat.trim();
                        setLabelWhat(null);
                        void annotate(what);
                      }
                    }}
                    maxLength={MAX_PROMPT}
                    aria-label="What to label, then Enter; Enter alone labels the main parts"
                    placeholder="Label what? Enter"
                    style={fieldStyle}
                  />
                ))}
              {handwritten && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handwriting()}
                  title="Type out the selected handwriting. A picture of it goes to your key's provider"
                  style={pillStyle(palette, !busy)}
                >
                  Handwriting to text
                </button>
              )}
              <datalist id={`${tabIds}-languages`}>
                {LANGUAGES.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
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
                  {status.undoId && aiUndoable > 0 && game.canUndoGeneration(status.undoId) && (
                    <>
                      {" · "}
                      <button
                        type="button"
                        style={link}
                        onClick={() => {
                          const undone = game.undoGeneration(status.undoId!);
                          // held off while earlier changes are saved: a toast says so, and this Undo stays
                          if (!undone && game.canUndoGeneration(status.undoId!)) return;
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
              {status.kind === "idle" && text.length > MAX_PROMPT - 100 && `${text.length} / ${MAX_PROMPT}`}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
