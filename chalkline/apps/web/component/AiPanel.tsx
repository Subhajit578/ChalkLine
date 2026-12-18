"use client";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import axios from "axios";
import { ArrowLeftRight, Sparkles, X } from "lucide-react";
import type { Game } from "@/draw/Game";
import {
  aiAnnotate,
  aiAsk,
  aiBrainstorm,
  aiDraw,
  aiHandwriting,
  aiImage,
  aiPick,
  aiTidy,
  aiWords,
  clearChat,
  getChat,
  imageDescription,
  type AskKind,
  type GenerationResult,
  type NoteToRead,
  type WordsMode,
} from "@/draw/http";
import { visionCopy } from "@/draw/vision";
import { notePicture } from "@/draw/exportBoard";
import { firstNotes, HANDWRITING_STROKES } from "@/draw/handwriting";
import { sidePanelSpot, type Area } from "@/draw/placement";
import { THEMES } from "@/draw/theme";
import { freeAi, freeLabel, imageKeyOf, listAiKeys, type FreeAi } from "@/lib/aiKeys";
import { errorMessage, RequestFailed } from "@/lib/errors";
import { DOCK_MARGIN, type Dock } from "./useDock";
import { AiPanelArt, AiPanelHero, panelFonts } from "./AiPanelArt";
import { AiChat, stopAnswer, type AiRequest, type Line } from "./AiChat";
import { ConfirmDialog } from "./ConfirmDialog";
import { linkStyle, MAX_PROMPT, pillStyle, PromptBox } from "./PromptBox";

// the language last translated into, while the page is open
let lastLanguage = "";
// each board's chat as this page has it: what a change to the board did is never saved, so it lasts until a reload
const chats = new Map<string, Line[]>();

const LANGUAGES = [
  "Arabic", "Bengali", "Chinese (Simplified)", "Chinese (Traditional)", "Dutch", "English", "French", "German", "Greek", "Hebrew", "Hindi",
  "Indonesian", "Italian", "Japanese", "Korean", "Polish", "Portuguese", "Russian", "Spanish", "Swedish", "Thai", "Turkish", "Ukrainian", "Vietnamese",
];

// the buttons that ask about the board, and the line each puts in the chat: of the board, or of the selection
const REVIEWS = [
  { kind: "summary", label: "Summarise", line: ["Summarise this board", "Summarise the selection"] },
  { kind: "critique", label: "Critique", line: ["Critique this board", "Critique the selection"] },
] as const;

// dark on a light board too, by choice, with the teal the rest of the app uses
const palette = { ...THEMES.dark, panel: "rgba(24, 26, 31, 0.96)", panelMuted: "rgba(255, 255, 255, 0.62)", accent: "#2dd4bf" };
// the arrow on teal
const SEND_INK = "#0b0c0f";
const SPENT = "That's today's free AI used up - it comes back at midnight UTC.";
const FREE_PRIVACY = "Free AI runs on Groq, OpenRouter and Google's free tiers, which may keep what you send. Use your own key for private boards.";
const PANEL_WIDTH = 380;

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const skipped = (n: number) => (n > 0 ? ` · ${n} skipped` : "");
const done = (text: string, undoId: string | null): Line => ({ role: "done", text, ...(undoId && { undoId }) });

/**
 * Ask ChalkLine AI: one private chat. A typed message goes to the model
 * first, which reads only its words and picks: draw it, answer it from the
 * board, or tidy the selected shapes. The buttons each do one thing. While
 * a request runs, nothing else can be sent. Runs the full height of the left
 * or right side, clear of the toolbar and the top-right corner, and moves
 * only to the other side; the board stays usable beside it - you can change
 * the selection while it is open.
 */
export function AiPanel({
  game,
  roomId,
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
  selectionCount: number;
  /** changes whenever the selection does */
  selectionKey: number;
  /** AI actions this tab can take back; the toolbar's undo changes it, and the chat's Undo is checked again */
  aiUndoable: number;
  viewport: { w: number; h: number };
  /** what it must not cover: the toolbar and the top-right corner */
  avoid: Area[];
  /** the side it was left on last time, if it has been open before */
  dock: Dock | null;
  onDock: (dock: Dock) => void;
  /** where the toolbar is on screen, so a new drawing is not put under it */
  toolbar: Area | null;
  onClose: () => void;
  /** a summary asked for from outside (the changes note), which the chat runs */
  request?: AiRequest | null;
  onRequestTaken?: () => void;
}) {
  const ids = useId();
  const [text, setText] = useState("");
  const [lines, setLines] = useState<Line[] | null>(() => chats.get(roomId) ?? null);
  // the request running: its line in the chat, what it is doing, and its answer so far
  const [asking, setAsking] = useState<string | null>(null);
  const [doing, setDoing] = useState("");
  const [answer, setAnswer] = useState("");
  // the line under the box: a hint, or why the last request failed
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [using, setUsing] = useState("");
  // which key and model Image… will spend on, which needn't be the default one; empty until the keys have loaded
  const [imageWith, setImageWith] = useState("");
  const [noKey, setNoKey] = useState(false);
  // ChalkLine's free AI, when there's no key of your own: what it said, and today's uses left
  const [free, setFree] = useState<FreeAi | null>(null);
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
  // whether the running request lit the "asking ChalkLine AI" badge, which only changes to the board do
  const lit = useRef(false);
  const taken = useRef<number | null>(null);
  const panel = useRef<HTMLElement>(null);
  // first time open: the right
  const [side, setSide] = useState<"left" | "right">(dock?.edge === "left" ? "left" : "right");
  const width = Math.min(PANEL_WIDTH, viewport.w - 2 * DOCK_MARGIN);
  const spot = sidePanelSpot(side, width, { width: viewport.w, height: viewport.h }, DOCK_MARGIN, avoid);
  const otherSide = side === "left" ? "right" : "left";
  const swapSides = () => {
    setSide(otherSide);
    onDock({ edge: otherSide, offset: 0 });
  };
  const field = useRef<HTMLTextAreaElement>(null);
  const keyLink = useRef<HTMLAnchorElement>(null);
  // focus goes back where it came from on close: ✨, or wherever "/" was pressed
  const opener = useRef(document.activeElement as HTMLElement | null);
  const close = () => {
    opener.current?.focus();
    onClose();
  };

  const busy = asking !== null;
  // a conversation quiets the art and takes the headline's place
  const settled = busy || (lines?.length ?? 0) > 0;
  const ready = lines !== null && !busy && !noKey && free?.left !== 0;
  const tidyable = selectionCount >= 2;
  const canSend = ready && (tidyable || text.trim() !== "");

  useEffect(() => {
    field.current?.focus();
    let cancelled = false;
    listAiKeys()
      .then((keys) => {
        if (cancelled) return;
        const key = keys.find((k) => k.isDefault) ?? keys[0];
        if (key) setUsing(`${key.label} · ${key.defaultModel ?? "no model chosen"}`);
        else
          void freeAi()
            .then((f) => {
              if (cancelled) return;
              setFree(f);
              if (!f.on || f.guest || f.left === 0) setNoKey(true);
              else setUsing(freeLabel(f));
            })
            .catch(() => !cancelled && setNoKey(true));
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

  // the saved questions and answers, the first time this page opens the chat
  useEffect(() => {
    if (chats.has(roomId)) return;
    let cancelled = false;
    getChat(roomId)
      .then((saved) => {
        if (cancelled) return;
        const history = saved.map(({ role, text }) => ({ role, text }));
        chats.set(roomId, history);
        setLines(history);
      })
      .catch((err) => {
        if (cancelled) return;
        setLines([]);
        setNote({ text: errorMessage(err, "Could not load your chat"), error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [roomId]);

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

  // a summary asked for from outside runs once the chat is ready for it, or nowhere without a key
  useEffect(() => {
    if (!request) return;
    if (noKey) return onRequestTaken?.();
    if (!ready || taken.current === request.id) return;
    taken.current = request.id;
    onRequestTaken?.();
    void begin(request.question, (signal) => answerOf(request.question, "summary", signal, request.focus));
    // begin is a fresh function each render; `taken` keeps this to once per request
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, ready, noKey, onRequestTaken]);

  // this page's copy, or what is on screen when a hot reload in development has emptied the copy
  const current = () => chats.get(roomId) ?? lines ?? [];

  /** The chat as it is now, for this page and on screen. */
  function rewrite(next: Line[]) {
    chats.set(roomId, next);
    setLines(next);
  }

  /**
   * One request from the panel. What was asked shows in the chat at once and
   * stays, with what came of it; a failure says why under the box instead,
   * and gives typed words back to try again.
   */
  async function begin(said: string, work: (signal: AbortSignal) => Promise<Line>, typed = "") {
    // a clicked button would otherwise keep focus, and Backspace there deletes the selection on the board
    field.current?.focus();
    const controller = new AbortController();
    abort.current = controller;
    setAsking(said);
    setDoing("Thinking…");
    setAnswer("");
    setNote(null);
    try {
      const outcome = await work(controller.signal);
      rewrite([...current(), { role: "user", text: said }, outcome]);
    } catch (err) {
      if (typed) setText((current) => current || typed);
      if (!controller.signal.aborted && !axios.isCancel(err)) setNote({ text: errorMessage(err, "Could not reach ChalkLine AI"), error: true });
    } finally {
      // a free use was taken or given back: show what's left, and when that was the last
      if (free)
        void freeAi()
          .then((f) => {
            setFree(f);
            setUsing(freeLabel(f));
            if (f.left === 0) setNote({ text: SPENT, error: false });
          })
          .catch(() => {});
      if (lit.current) game.setAiBusy(false);
      lit.current = false;
      setAsking(null);
      setAnswer("");
      abort.current = null;
    }
  }

  /** A request that will change the board: say so under the box, and to everyone on the board. */
  function changing(what: string) {
    setDoing(what);
    lit.current = true;
    game.setAiBusy(true);
  }

  /** The answer to a question about the board, shown as it's written. Stopped partway, what arrived is kept, marked, as the server keeps it. */
  async function answerOf(question: string, kind: AskKind, signal: AbortSignal, focus?: string[]): Promise<Line> {
    let said = "";
    try {
      const board = game.boardDigest(focus && new Set(focus));
      await aiAsk(roomId, { question, board, kind }, (piece) => {
        setDoing("Answering…");
        setAnswer((said += piece));
      }, signal);
      return { role: "assistant", text: said.trim() };
    } catch (err) {
      if (signal.aborted && said.trim()) return { role: "assistant", text: `${said.trim()} (stopped)` };
      throw err;
    }
  }

  /** A typed message: the model picks what it asks for, then that runs. Enter alone with shapes selected just tidies them. */
  function send() {
    if (!canSend) return;
    const typed = text.trim();
    setText("");
    // read now: the selection may change while the pick is made
    const target = tidyable ? game.tidyTarget() : null;
    void begin(
      typed || `Tidy the ${count(selectionCount, "selected shape")}`,
      async (signal) => {
        const pick = typed ? await aiPick(typed, target !== null, signal) : "tidy";
        if (pick === "ask") return answerOf(typed, "ask", signal);
        if (pick === "tidy" && target) {
          changing("Tidying…");
          const { ops, rejected } = await aiTidy(roomId, typed, target.boxes, signal);
          const { count: moved, undoId } = game.applyTidy(ops, target.ids);
          return done(moved > 0 ? `Tidied ${count(moved, "shape")}${skipped(rejected)}` : "They were already tidy", undoId);
        }
        changing("Drawing…");
        return place(await aiDraw(roomId, typed, signal));
      },
      typed,
    );
  }

  /** A drawing put on the board beside what's there, in the part of the screen the panel and toolbar leave free, and what to say about it. */
  function place(result: GenerationResult, anchor?: { id: string; x: number; y: number }): Line {
    const covered = [panel.current?.getBoundingClientRect(), toolbar].filter((area): area is Area => area != null);
    const { count: drawn, undoId } = game.applyGeneration(result, covered, anchor);
    // notes and labels are the tinted boxes, counted as such however they were asked for
    const notes = result.shapes.filter((s) => s.type === "rect" && s.fill === "solid").length;
    const what =
      result.diagram === "image" ? "Added an image"
      : result.diagram === "annotations" ? `Labelled ${count(notes, "part")}`
      : result.diagram === "sticky_notes" ? `Added ${count(notes, "note")}`
      : `Drew ${count(drawn, "shape")}`;
    return done(`${what}${skipped(result.rejected)}`, undoId);
  }

  /** A hint under the box, for a button that had nothing to send. */
  function hint(text: string) {
    field.current?.focus();
    setNote({ text, error: false });
  }

  /** Brainstorm: sticky notes about the board, the selection marked as what they're about, on the topic typed. */
  function brainstorm(about: string) {
    if (!ready) return;
    const board = game.boardDigest();
    if (!about && board.nodes.length + board.sequences.length + board.words.length === 0) return hint("Say what to brainstorm about, or draw something first");
    void begin(about ? `Brainstorm: ${about}` : `Brainstorm about ${selectionCount > 0 ? "the selection" : "this board"}`, async (signal) => {
      changing("Brainstorming…");
      return place(await aiBrainstorm(roomId, about, board, signal));
    });
  }

  /** Image…: a picture made from words with your key's Images model, placed like a drawing. */
  function makeImage(prompt: string) {
    if (!ready) return;
    void begin(`Image: ${prompt}`, async (signal) => {
      changing("Making the image…");
      return place(await aiImage(roomId, prompt, signal));
    });
  }

  /** Annotate…: labels for the selected image's parts beside it, each with an arrow, from a copy at a size models read whole. */
  function annotate(what: string) {
    if (!ready) return;
    void begin(what ? `Annotate: ${what}` : "Annotate the image", async (signal) => {
      changing("Labelling…");
      const target = await game.annotateTarget();
      if (!target) throw new RequestFailed("That image couldn't be loaded, so it can't be annotated");
      const copy = await visionCopy(target.bitmap).catch(() => {
        throw new RequestFailed("This browser couldn't prepare that image");
      });
      const result = await aiAnnotate(roomId, what, copy, target.box, target.taken, signal);
      return place(result, { id: target.id, x: target.box.x, y: target.box.y });
    });
  }

  /** Handwriting to text: each selected note read from a picture of its strokes alone, and typed where it was in their place. */
  function handwriting() {
    if (!ready) return;
    const all = game.handwritingNotes();
    const notes = firstNotes(all);
    if (notes.length === 0) {
      return hint(
        all[0]
          ? `That note has ${all[0].strokes.length} strokes, more than can be typed out at once (${HANDWRITING_STROKES}) - select part of it`
          : "No handwriting in the selection",
      );
    }
    void begin("Handwriting to text", async (signal) => {
      changing("Reading the handwriting…");
      const sent: NoteToRead[] = [];
      for (const { strokes, box, color } of notes) {
        const image = await notePicture(strokes).catch(() => {
          throw new RequestFailed("This browser couldn't prepare that handwriting");
        });
        sent.push({ image, box, color });
      }
      const result = await aiHandwriting(roomId, sent, signal);
      const { count: typed, undoId } = game.applyHandwriting(result, notes);
      const blank = notes.length - result.shapes.length;
      const changed = result.shapes.length - typed;
      const message = [
        typed > 0 ? `Read ${count(typed, "note")}` : "Nothing was replaced",
        blank > 0 && `${blank} had no words`,
        changed > 0 && `${changed} changed meanwhile`,
        all.length > notes.length && `did ${notes.length} of ${all.length} - press again for the rest`,
      ];
      return done(message.filter(Boolean).join(" · "), undoId);
    });
  }

  /** Fix spelling or Translate: the words on the selection, or else the board, changed in place for everyone. */
  function words(wordsMode: WordsMode, into?: string) {
    if (!ready) return;
    const { items, total } = game.wordsTarget();
    const scope = selectionCount > 0 ? "the selection" : "the board";
    if (items.length === 0) return hint(`No words ${selectionCount > 0 ? "in" : "on"} ${scope} to ${wordsMode === "spelling" ? "check" : "translate"}`);
    void begin(wordsMode === "spelling" ? `Fix the spelling of ${scope}` : `Translate ${scope} into ${into}`, async (signal) => {
      changing(wordsMode === "spelling" ? "Checking the spelling…" : "Translating…");
      const { changes, skipped: unanswered } = await aiWords(roomId, { mode: wordsMode, language: into, items }, signal);
      const { count: changed, undoId } = game.applyWords(changes, new Map(items.map((i) => [i.id, i.text])));
      const result =
        wordsMode === "spelling"
          ? changed > 0 ? `Fixed ${count(changed, "shape")}` : "No spelling mistakes found"
          : changed > 0 ? `Translated ${count(changed, "shape")} into ${into}` : `Nothing needed translating into ${into}`;
      const rest = total > items.length ? ` · did ${items.length} of ${total} - select the rest to do them` : "";
      return done(`${result}${skipped(unanswered)}${rest}`, undoId);
    });
  }

  function undo(index: number) {
    const id = lines?.[index]?.undoId;
    if (!id) return;
    const undone = game.undoGeneration(id);
    // held off while earlier changes are saved: a toast says so, and this Undo stays
    if (!undone && game.canUndoGeneration(id)) return;
    rewrite(current().map((line, i) => (i === index ? { role: line.role, text: `${line.text} · ${undone ? "undone" : "nothing left to undo"}` } : line)));
    field.current?.focus();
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
      rewrite([]);
      setNote(null);
    } catch (err) {
      setNote({ text: errorMessage(err, "Could not clear your chat"), error: true });
    }
  }

  const surface: CSSProperties = {
    background: palette.panel,
    border: `1px solid ${palette.panelBorder}`,
    color: palette.panelText,
    backdropFilter: "blur(8px)",
    // the browser's own parts too: focus ring, placeholder, scrollbar
    colorScheme: "dark",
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
      className={panelFonts}
      style={{
        ...surface,
        position: "fixed",
        top: spot.top,
        bottom: spot.bottom,
        [side]: spot.inset,
        // under the toolbar (30), whose menus open over it
        zIndex: 25,
        width,
        boxSizing: "border-box",
        padding: 8,
        borderRadius: 12,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        gap: 8,
        fontFamily: "var(--font-space-grotesk), system-ui, sans-serif",
        fontSize: 13,
      }}
    >
      <AiPanelArt accent={palette.accent} quiet={settled && !noKey} />
      <header style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button type="button" onClick={swapSides} aria-label={`Move the AI panel to the ${otherSide}`} title={`Move to the ${otherSide}`} style={quiet}>
          <ArrowLeftRight size={16} />
        </button>
        <Sparkles size={16} aria-hidden color={palette.accent} />
        <span style={{ fontWeight: 600 }}>ChalkLine AI</span>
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
        <>
          <AiPanelHero accent={palette.accent} muted={palette.panelMuted} line="Draw diagrams, screens and brainstorms, or ask about this board." />
          <p style={{ margin: 0, padding: "4px 2px 6px", color: palette.panelMuted }}>
            {free?.on && free.guest
              ? "Sign up to use ChalkLine's free AI, or add your own API key. "
              : free?.on && free.left === 0
                ? `${SPENT} `
                : "ChalkLine AI uses your own API key. "}
            Add a key from the{" "}
            <a ref={keyLink} href="/dashboard" style={{ color: palette.accent }}>
              dashboard
            </a>
            : your account → AI keys.
          </p>
        </>
      ) : (
        <>
          {lines !== null && !settled ? (
            <>
              <AiPanelHero
                accent={palette.accent}
                muted={palette.panelMuted}
                line={`Ask about what's on this board${selectionCount > 0 ? ", the selected shapes first" : ""}, or describe something to draw. Only you see this chat.`}
              />
              {free && <p style={{ margin: 0, paddingLeft: 2, fontSize: 12, color: palette.panelMuted }}>{FREE_PRIVACY}</p>}
            </>
          ) : (
            <AiChat
              lines={lines}
              asking={asking}
              answer={answer}
              palette={palette}
              canUndo={(id) => aiUndoable > 0 && game.canUndoGeneration(id)}
              onUndo={undo}
            />
          )}

          {picture && picture.description !== undefined && (
            <p style={{ margin: 0, paddingLeft: 2, fontSize: 12, color: palette.panelMuted, overflowWrap: "anywhere" }}>
              {picture.description ? `This image: ${picture.description}` : "This image isn't described yet."}
            </p>
          )}

          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            {REVIEWS.map((r) => (
              <button
                key={r.kind}
                type="button"
                disabled={!ready}
                onClick={() => {
                  const line = r.line[selectionCount > 0 ? 1 : 0];
                  void begin(line, (signal) => answerOf(line, r.kind, signal));
                }}
                style={pillStyle(palette, ready)}
              >
                {r.label}
                {selectionCount > 0 ? " selection" : ""}
              </button>
            ))}
            <button
              type="button"
              disabled={!ready}
              onClick={() => words("spelling")}
              title={`Fix the spelling of the words ${selectionCount > 0 ? "in the selection" : "on the board"}`}
              style={pillStyle(palette, ready)}
            >
              Fix spelling
            </button>
            {language === null ? (
              <button
                type="button"
                disabled={!ready}
                onClick={() => {
                  setTopic(null);
                  setImagePrompt(null);
                  setLabelWhat(null);
                  setLanguage(lastLanguage);
                }}
                title={`Translate the words ${selectionCount > 0 ? "in the selection" : "on the board"}`}
                style={pillStyle(palette, ready)}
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
                    words("translate", lastLanguage);
                  }
                }}
                list={`${ids}-languages`}
                maxLength={40}
                aria-label="Language to translate into, then Enter"
                placeholder="Into which language? Enter"
                style={fieldStyle}
              />
            )}
            {topic === null ? (
              <button
                type="button"
                disabled={!ready}
                onClick={() => {
                  setLanguage(null);
                  setImagePrompt(null);
                  setLabelWhat(null);
                  setTopic("");
                }}
                title={`Sticky notes about ${selectionCount > 0 ? "the selection" : "the board"}`}
                style={pillStyle(palette, ready)}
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
                    brainstorm(about);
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
                disabled={!ready}
                onClick={() => {
                  setLanguage(null);
                  setTopic(null);
                  setLabelWhat(null);
                  setImagePrompt("");
                }}
                title={imageWith ? `An image made from words. ${imageWith}` : "An image made from words, with your key's Images model"}
                style={pillStyle(palette, ready)}
              >
                Image…
              </button>
            ) : (
              <>
                <input
                  autoFocus
                  aria-describedby={imageWith ? `${ids}-image-with` : undefined}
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
                      makeImage(prompt);
                    }
                  }}
                  maxLength={MAX_PROMPT}
                  aria-label="What image to make, then Enter"
                  placeholder="An image of what? Enter"
                  style={fieldStyle}
                />
                {imageWith && (
                  <span id={`${ids}-image-with`} style={{ fontSize: 12, color: palette.panelMuted }}>
                    {imageWith}
                  </span>
                )}
              </>
            )}
            {picture &&
              (labelWhat === null ? (
                <button
                  type="button"
                  disabled={!ready}
                  onClick={() => {
                    setLanguage(null);
                    setTopic(null);
                    setImagePrompt(null);
                    setLabelWhat("");
                  }}
                  title="Labels for this image's parts, with arrows"
                  style={pillStyle(palette, ready)}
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
                      annotate(what);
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
                disabled={!ready}
                onClick={handwriting}
                title="Type out the selected handwriting. A picture of it goes to your key's provider"
                style={pillStyle(palette, ready)}
              >
                Handwriting to text
              </button>
            )}
            <datalist id={`${ids}-languages`}>
              {LANGUAGES.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>

          <PromptBox
            field={field}
            value={text}
            onChange={setText}
            onSend={send}
            canSend={canSend}
            busy={busy}
            label="Your message to ChalkLine AI: a question about the board, or something to draw"
            sendLabel="Send"
            // short enough for one line in the rounded box
            placeholder={tidyable ? "Enter tidies them, or ask or draw" : "Ask about the board, or draw something"}
            palette={palette}
            sendInk={SEND_INK}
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
              color: note?.error && !busy ? palette.colors.red : palette.panelMuted,
            }}
          >
            {busy ? (
              <>
                {doing}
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
              (note?.text ?? (text.length > MAX_PROMPT - 100 ? `${text.length} / ${MAX_PROMPT}` : null))
            )}
            {lines !== null && lines.length > 0 && !busy && (
              <button type="button" style={{ ...link, marginLeft: "auto", color: palette.panelMuted }} onClick={() => setConfirming(true)}>
                Clear chat
              </button>
            )}
          </p>
        </>
      )}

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
              message="Your messages and answers on this board are deleted; what was drawn stays on the board. Nobody else's chat changes. This can't be undone."
              confirmLabel="Clear chat"
              onConfirm={() => void clear()}
              onCancel={closeConfirm}
            />
          </div>,
          document.body,
        )}
    </section>
  );
}
