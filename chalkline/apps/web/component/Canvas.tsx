"use client";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./IconButton";
import {
  Circle,
  Monitor,
  Moon,
  Pencil,
  PencilRuler,
  RectangleHorizontalIcon,
  Sun,
  Trash2,
  Sparkles,
  Undo2,
  Minus,
  MoveUpRight,
  MoveRight,
  CornerDownRight,
  Diamond,
  Triangle,
  Cylinder,
  Type,
  Eraser,
  MousePointer2,
  Image as ImageIcon,
  Plus,
  Maximize,
  Hand,
  Compass,
  Grid2x2,
  FileDown,
  FileCode2,
  Workflow,
  GripVertical,
  GripHorizontal,
  StickyNote as NoteIcon,
  Volume2,
  Square,
} from "lucide-react";
import { Game, TextRequest } from "@/draw/Game";
import type { Edge } from "@/draw/routing";
import TextOverlay from "./TextOverlay";
import { makeNotice, ToastStack, type Notice, type NoticeAction } from "./Toast";
import { useAutoTitle } from "./useAutoTitle";
import { ConfirmDialog } from "./ConfirmDialog";
import { ExportTextDialog } from "./ExportTextDialog";
import { toMermaid } from "@/draw/mermaid";
import { toPlantUml } from "@/draw/plantuml";
import { BoardPeople } from "./BoardPeople";
import { StickyNote, wasNoteOpen } from "./StickyNote";
import { clearOfToolbar } from "@/draw/placement";
import { saveBoardAsPdf } from "@/lib/pdf";
import { AiPanel } from "./AiPanel";
import type { AiRequest } from "./AiChat";
import { ChangesNote } from "./ChangesNote";
import { FoundNote } from "./FoundNote";
import { readFound } from "@/draw/found";
import type { BoardLine } from "@/draw/speech";
import { currentReading, speaker, subscribeReading } from "@/lib/speak";
import { useBoardLines } from "./useBoardLines";
import { DOCK_MARGIN, useDock, type Dock } from "./useDock";
import { DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE, FONTS } from "@/draw/renderer";
import type { ConnectionStatus, RoomConnection } from "@/draw/connection";
import { useTheme } from "./ThemeProvider";
import { IDENTITY_CAMERA, type Camera } from "@/draw/camera";
import {
  COLOR_NAMES,
  DEFAULT_COLOR,
  THEMES,
  resolveColor,
  type ColorName,
  type Palette,
  type ThemeChoice,
} from "@/draw/theme";
/** "arrow" is the elbow arrow; all three arrow tools save the same "arrow" shape, only the points differ. */
export type Tool =
  | "circle"
  | "sphere"
  | "rect"
  // drawn in a rect's box; tool names match the stored `kind`
  | "rhombus"
  | "parallelogram"
  | "triangle"
  | "cylinder"
  | "pencil"
  // draws like the pencil; a stroke that is clearly a shape is saved as that shape
  | "smartPencil"
  | "line"
  | "arrow"
  | "slantArrow"
  | "straightArrow"
  | "text"
  | "eraser"
  | "select"
  | "hand";

export function Canvas({
  roomId,
  slug,
  connection,
  connectionStatus,
  connectionMessage,
  autoTitle,
  onRename,
}: {
  roomId: string;
  /** the canvas's name, used for the exported filename */
  slug: string;
  /** whether this board may still be named from what's on it: unnamed, and ours */
  autoTitle: boolean;
  onRename: (name: string) => void;
  /** socket to this board; RoomCanvas owns and closes it */
  connection: RoomConnection;
  connectionStatus: ConnectionStatus;
  connectionMessage?: string;
}) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  /**
   * Physical pixels per CSS pixel.
   *
   * 1 until the effect below runs, because window does not exist while this
   * renders on the server. Starting at the real value would mean guessing.
   */
  const [dpr, setDpr] = useState(1);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game>();
  const [selectedTool, setSelectedTool] = useState<Tool>("circle");
  // a palette name; the theme decides what it looks like
  const [selectedColor, setSelectedColor] = useState<ColorName>(DEFAULT_COLOR);
  // the family new text is typed and saved in
  const [selectedFont, setSelectedFont] = useState<string>(DEFAULT_FONT_FAMILY);
  // where the text editor is open, or null when there isn't one
  const [editing, setEditing] = useState<TextRequest | null>(null);
  // messages shown over the board: server refusals, load failures, confirmations
  const [notices, setNotices] = useState<Notice[]>([]);
  const [confirmingClear, setConfirmingClear] = useState(false);
  // an export is seconds of work, not a toggle: the button is disabled
  // while one runs so a double press cannot start two
  const [exporting, setExporting] = useState(false);
  const [textExport, setTextExport] = useState<{ format: TextFormat; text: string; leftOut: string[]; selection: boolean } | null>(null);
  // mirrored from Game so the zoom readout and the text editor can react to
  // it; Game remains the owner, this is a copy for rendering
  const [camera, setCamera] = useState<Camera>(IDENTITY_CAMERA);
  // whether any shape is on screen; drives the offer to scroll back
  const [contentVisible, setContentVisible] = useState(true);
  const [gridOn, setGridOn] = useState(true);
  // where the toolbar sits, so the top-right corner can stay out from under it
  const [toolbarRect, setToolbarRect] = useState<DOMRect | null>(null);
  const [cornerRect, setCornerRect] = useState<DOMRect | null>(null);
  // where the AI panel was left, so it opens there again
  const [aiDock, setAiDock] = useState<Dock | null>(null);
  const aiAvoid = useMemo(() => [toolbarRect, cornerRect].filter((r): r is DOMRect => r !== null), [toolbarRect, cornerRect]);
  const [noteOpen, setNoteOpen] = useState(() => wasNoteOpen(roomId));
  const fileInputRef = useRef<HTMLInputElement>(null);

  const showNotice = useCallback(
    (message: string, tone: "error" | "info" | "success" = "error", action?: NoticeAction) => {
      setNotices((current) => [...current, makeNotice(message, tone, false, action)]);
    },
    []
  );

  const dismissNotice = useCallback((id: string) => {
    setNotices((current) => current.filter((n) => n.id !== id));
  }, []);
  const { theme, choice, cycle } = useTheme();
  const palette = THEMES[theme];
  useAutoTitle(game, roomId, autoTitle, onRename, showNotice);

  // Connection status as a notice that stays while it's true. Drawing
  // continues offline (changes are queued), but the user must know not to
  // close the tab.
  const connectionNotice = useRef<string | null>(null);
  useEffect(() => {
    const raise = (message: string) => {
      const notice = makeNotice(message, "error", true);
      connectionNotice.current = notice.id;
      setNotices((current) => [...current, notice]);
    };
    const lower = () => {
      if (!connectionNotice.current) return false;
      dismissNotice(connectionNotice.current);
      connectionNotice.current = null;
      return true;
    };

    if (connectionStatus === "reconnecting") {
      if (!connectionNotice.current) {
        raise("Connection lost - reconnecting. Keep this tab open: your changes are saved once you are back online.");
      }
    } else if (connectionStatus === "closed") {
      lower();
      raise(connectionMessage ?? "Disconnected from this board. Reload to try again.");
    } else if (connectionStatus === "online" && lower()) {
      showNotice("Back online", "success");
    }
  }, [connectionStatus, connectionMessage, dismissNotice, showNotice]);

  useEffect(() => {
    game?.setTool(selectedTool);
  }, [selectedTool, game]);

  useEffect(() => {
    game?.setColor(selectedColor);
  }, [selectedColor, game]);

  useEffect(() => {
    game?.setTheme(theme);
  }, [theme, game]);

  useEffect(() => {
    game?.setOnTextRequest((at) => setEditing(at));
  }, [game]);

  // A notice from the board with a button is the smart pencil's "Made it a
  // circle - Undo". Only the latest snap can be taken back, so it replaces
  // the one before: quick drawing doesn't stack toasts.
  const snapNotice = useRef<string | null>(null);
  useEffect(() => {
    game?.setOnNotice((message, tone, action) => {
      if (!action) return showNotice(message, tone);
      const notice = makeNotice(message, tone, false, action);
      const previous = snapNotice.current;
      snapNotice.current = notice.id;
      setNotices((current) => [...current.filter((n) => n.id !== previous), notice]);
    });
  }, [game, showNotice]);

  // Game asks for a tool change after adding an image, so the picture arrives
  // ready to move rather than leaving the drawing tool armed over it
  useEffect(() => {
    game?.setOnToolChange(setSelectedTool);
  }, [game]);

  useEffect(() => {
    game?.setOnCameraChange(setCamera);
  }, [game]);

  useEffect(() => {
    game?.setOnContentVisibilityChange(setContentVisible);
  }, [game]);

  useEffect(() => {
    game?.setOnGridChange(setGridOn);
  }, [game]);

  const [aiUndoable, setAiUndoable] = useState(0);
  useEffect(() => {
    game?.setOnGenerationsChange(setAiUndoable);
  }, [game]);

  // Opened from a search result: the shapes it named are read off the address once, and taken off it,
  // so a reload doesn't highlight them again. They wait for the board to load
  const wanted = useRef<string[] | null>(null);
  const [found, setFound] = useState<ReadonlySet<string> | null>(null);
  const dismissFound = useCallback(() => setFound(null), []);
  useEffect(() => {
    const ids = readFound(window.location.hash);
    if (!ids) return;
    wanted.current = ids;
    window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  }, []);
  useEffect(() => {
    game?.setOnLoaded(() => {
      const ids = wanted.current && new Set(wanted.current);
      wanted.current = null;
      // when none of them are on the board any more the game says so, and there's nothing to point at
      if (ids && game.zoomToShapes(ids)) setFound(ids);
    });
  }, [game]);

  // Read aloud: the page's speaker says which line it is on, and that line's shapes are highlighted.
  // The board has one highlight, so the notes under the faces give theirs up while a reading has it
  const { lines: boardLines, linesNow } = useBoardLines(game, slug);
  const reading = useSyncExternalStore(subscribeReading, currentReading, () => null);
  const readingBoard = reading?.key === "board";
  const spoken = useRef<BoardLine[]>([]);
  useEffect(() => {
    if (!game || !readingBoard) return;
    const ids = new Set(spoken.current[reading?.line ?? -1]?.ids);
    game.setHighlighted(ids);
    // the view follows the reading, but only to a line that doesn't already show
    game.reveal(ids);
    return () => game.setHighlighted(new Set());
  }, [game, readingBoard, reading]);
  // leaving the board stops the reading
  useEffect(() => () => speaker()?.stop(), []);
  function toggleReading() {
    if (!game) return;
    if (readingBoard) return speaker()?.stop();
    spoken.current = linesNow(game.hasSelection());
    speaker()?.read("board", spoken.current.map((l) => l.text));
  }

  const [aiOpen, setAiOpen] = useState(false);
  // a summary the changes note asked for, until the Ask tab takes it
  const [aiRequest, setAiRequest] = useState<AiRequest | null>(null);
  const summariseChanges = useCallback((ids: string[]) => {
    setAiRequest({ id: Date.now(), question: "Summarise what changed since my last visit", focus: ids });
    setAiOpen(true);
  }, []);
  const takeAiRequest = useCallback(() => setAiRequest(null), []);
  const [selectionCount, setSelectionCount] = useState(0);
  // moves on every change, even one that keeps the count (one image selected instead of another)
  const [selectionKey, setSelectionKey] = useState(0);
  useEffect(() => {
    game?.setOnSelectionChange((n) => {
      setSelectionCount(n);
      setSelectionKey((k) => k + 1);
    });
  }, [game]);

  // "/" opens the AI panel, unless the key is being typed into a field or a dialog has the keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // AltGr arrives as Ctrl+Alt on Windows, and is how some layouts type "/"
      const modified = e.metaKey || ((e.ctrlKey || e.altKey) && !e.getModifierState("AltGraph"));
      if (e.key !== "/" || modified || e.repeat || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      setAiOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Images arrive three ways - dropped, pasted, or picked from the toolbar -
  // and all three end at Game.addImage. Paste is the one people actually use:
  // it is how a screenshot gets onto a board.
  useEffect(() => {
    if (!game) return;

    // Whether this drag is carrying a file at all. During dragover the files
    // themselves are not readable yet - only the item list is - so the kind
    // is all there is to go on, and it is enough.
    const carriesFile = (e: DragEvent) =>
      Array.from(e.dataTransfer?.items ?? []).some((item) => item.kind === "file") ||
      (e.dataTransfer?.types ?? []).includes("Files");

    const onDrop = (e: DragEvent) => {
      // Prevent the default for everything that lands on the board, not just
      // for the drops that turn into images. The board has already told the
      // browser it accepts drops, so bailing out without this leaves the
      // browser to handle the drop itself - which means navigating away from
      // the board to display whatever was dropped, losing the canvas.
      e.preventDefault();

      const file = e.dataTransfer?.files?.[0];
      if (!file) {
        // A drag with no file: an image dragged out of another tab or app,
        // which travels as a URL rather than bytes. Saying so beats a drop
        // that visibly does nothing.
        const url = e.dataTransfer?.getData("text/uri-list");
        showNotice(
          url
            ? "That came across as a link, not a file. Save the image first, then drop the file - or copy the image and paste it here."
            : "Nothing to add - that drag did not carry a file.",
          "info"
        );
        return;
      }

      // a drop lands where it was dropped, so its position crosses from screen
      // to world first - otherwise it lands somewhere else once the board has
      // been scrolled. A paste or the image button finds a clear spot itself.
      const rect = (e.target as HTMLElement)?.getBoundingClientRect?.();
      game.addImage(
        file,
        game.screenToWorld({
          x: e.clientX - (rect?.left ?? 0),
          y: e.clientY - (rect?.top ?? 0),
        })
      );
    };

    // Without this the browser never fires `drop` at all - it navigates away
    // to display the dragged file instead. Setting dropEffect alongside it is
    // what stops the cursor promising a "copy" the board will then refuse:
    // the badge now appears only for drags that really are files.
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = carriesFile(e) ? "copy" : "none";
    };

    const onPaste = (e: ClipboardEvent) => {
      // let a paste into the text editor stay a paste into the text editor
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      const file = Array.from(e.clipboardData?.files ?? [])[0];
      if (!file) {
        // Copying an image in another browser tab often puts only its HTML on
        // the clipboard, not the bytes - "Copy image" works, "Copy" on the
        // surrounding page does not.
        const looksLikeAnImage = Array.from(e.clipboardData?.items ?? []).some((item) =>
          item.type.startsWith("image/")
        );
        if (looksLikeAnImage) {
          showNotice(
            "That clipboard entry points at an image but does not contain it. Use \"Copy image\" at the source, or save it and drop the file here.",
            "info"
          );
        }
        return;
      }
      e.preventDefault();
      game.addImage(file);
    };

    window.addEventListener("drop", onDrop);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("paste", onPaste);
    };
  }, [game, showNotice]);

  useEffect(() => {
    const update = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  // devicePixelRatio is not constant: it changes when the window is dragged
  // to a display of a different density, and when the browser is zoomed.
  // There is no event for it, but a media query pinned to the current value
  // stops matching the moment it changes - so the query is rebuilt each time,
  // which is what the dependency is for.
  useEffect(() => {
    const update = () => setDpr(window.devicePixelRatio || 1);
    update();
    const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [dpr]);

  useEffect(() => {
    if (!canvasRef.current) return;
    const g = new Game(canvasRef.current, roomId, connection, theme);
    setGame(g);
    return () => g.destroy();
    // theme is read once here for the first paint; later changes go through setTheme
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, connection]);

  // Setting a canvas's width or height wipes its contents, so every resize needs
  // a repaint. Without this the board stays blank until the next draw.
  useEffect(() => {
    if (!game || size.w === 0) return;
    game.repaint();
  }, [game, size.w, size.h, dpr]);

  function handlePickImage(file: File) {
    if (!game) return;
    game.addImage(file);
  }

  function handleClear() {
    if (!game) return;
    setConfirmingClear(true);
  }

  /**
   * Save the board - or the selection, when there is one - as a PDF.
   *
   * Scope follows the selection rather than asking. Someone with shapes
   * selected who presses export almost always means those shapes, and a
   * menu offering a choice they have already made is a click in the way.
   * Deselecting is the way to say "all of it".
   *
   * Guarded by `exporting` because this is not instant: a large board
   * spends a second or two allocating and encoding a bitmap of tens of
   * megapixels, and a second press would start a second one alongside it.
   */
  async function handleExportPdf() {
    if (!game || exporting) return;
    setExporting(true);
    try {
      const scope = game.hasSelection() ? "selection" : "board";
      // renderExport explains itself to the person when it returns null
      const render = await game.renderExport(scope);
      if (render) {
        const suffix = scope === "selection" ? "-selection" : "";
        await saveBoardAsPdf(render, `${slug}${suffix}`);
      }
    } catch (err) {
      console.error("[export] could not export the board", err);
      showNotice("Could not export that board");
    } finally {
      setExporting(false);
    }
  }

  /** PDF, or the board as diagram text, with the same scope: the selection when there is one. */
  function handleExport(format: ExportFormat) {
    if (format === "pdf") return void handleExportPdf();
    if (!game) return;
    const selection = game.hasSelection();
    const { text, leftOut } = TEXT_FORMATS[format].write(game.exportDiagram());
    if (!text) {
      showNotice(selection ? "Nothing in the selection to export as a diagram" : "Nothing to export as a diagram yet", "info");
      return;
    }
    setTextExport({ format, text, leftOut, selection });
  }

  return (
    <div
      style={{
        height: "100vh",
        overflow: "hidden",
        background: palette.canvas,
      }}
    >
      {/* Two sizes, deliberately different. The width/height attributes are
          the backing store in physical pixels; the CSS size is what it
          occupies on the page. Setting only the first would make the canvas
          enormous, only the second would leave it soft on a Retina display -
          the ratio between them is what buys the sharpness. */}
      <canvas
        ref={canvasRef}
        // a canvas says nothing to a screen reader: it gets a name, and the board follows as text
        role="img"
        aria-label={`Whiteboard: ${slug}. What is on it follows as text.`}
        width={Math.round(size.w * dpr)}
        height={Math.round(size.h * dpr)}
        // touchAction: without it the browser scrolls and zooms the page and takes the touch away from the board
        style={{
          width: size.w,
          height: size.h,
          display: "block",
          touchAction: "none",
          userSelect: "none",
          WebkitUserSelect: "none",
          WebkitTouchCallout: "none",
        }}
        // a finger held still is a slow drag, not a request for the long-press menu
        onContextMenu={(e) => {
          if ((e.nativeEvent as PointerEvent).pointerType === "touch") e.preventDefault();
        }}
      />
      <BoardText lines={boardLines} />

      {/* key: each editor is a fresh instance. Reusing one would keep the
          previous text (the textarea is uncontrolled, so defaultValue only
          applies on mount) and the `finished` latch, which would make the
          second editor silently refuse to commit. */}
      {editing && (
        <TextOverlay
          key={editing.box?.id ?? editing.shape?.id ?? `${editing.at.x}-${editing.at.y}`}
          // Recomputed from the world point on every camera change, so
          // panning or zooming mid-edit carries the editor with the board
          // rather than leaving it stranded over the wrong place.
          at={game ? game.worldToScreen(editing.at) : editing.at}
          width={editing.width === undefined ? undefined : editing.width * camera.zoom}
          // an existing text keeps its own styling: editing must not restyle it;
          // a shape's words are always ink, as they are painted
          color={
            editing.box
              ? resolveColor("ink", theme)
              : editing.shape
              ? resolveColor(editing.shape.color, theme)
              : palette.colors[selectedColor]
          }
          // the stored size is in world units; what is typed has to match
          // what will be painted, which is that size times the zoom
          fontSize={(editing.shape?.fontSize ?? DEFAULT_FONT_SIZE) * camera.zoom}
          fontFamily={editing.box ? DEFAULT_FONT_FAMILY : editing.shape?.fontFamily ?? selectedFont}
          initialValue={editing.box?.label ?? editing.shape?.text}
          onCommit={(value) => {
            if (editing.box) {
              game?.editLabel(editing.box.id, value);
            } else if (editing.shape) {
              // editText handles the empty case by deleting the shape
              game?.editText(editing.shape.id, value);
            } else if (value.trim() !== "") {
              game?.addText(editing.at, value.trim(), DEFAULT_FONT_SIZE, selectedFont);
            }
            setEditing(null);
          }}
          onCancel={() => {
            // bring back the shape that was hidden while its editor was open
            game?.endTextEdit();
            setEditing(null);
          }}
        />
      )}

      {confirmingClear && (
        <ConfirmDialog
          title="Clear this board?"
          message="Every shape is removed for everyone in the room. This cannot be undone."
          confirmLabel="Clear board"
          onConfirm={() => {
            setConfirmingClear(false);
            game?.clearRoom();
          }}
          onCancel={() => setConfirmingClear(false)}
        />
      )}

      {textExport && (
        <ExportTextDialog
          title={TEXT_FORMATS[textExport.format].title}
          subtitle={`${textExport.selection ? "The selection" : "The board"} as ${TEXT_FORMATS[textExport.format].title}.`}
          text={textExport.text}
          leftOut={textExport.leftOut}
          fileName={`${slug}${textExport.selection ? "-selection" : ""}.${TEXT_FORMATS[textExport.format].extension}`}
          onNotice={showNotice}
          onClose={() => setTextExport(null)}
        />
      )}

      {/* accept + capture together: desktop gets a file picker, mobile offers
          the camera as well, which is the "camera photos" route */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        capture="environment"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handlePickImage(file);
          // reset, or picking the same file twice in a row fires no change
          e.target.value = "";
        }}
      />

      {/* Whenever nothing is on screen, whatever tool is in hand: getting lost
          is not something only the hand tool can do - a wheel scroll or a
          zoom will do it just as well, and needing to switch tools to find
          your way back is a strange thing to ask. Still conditional on being
          lost, so it never covers a board someone can already see. */}
      {!contentVisible && !aiOpen && (
        <button
          type="button"
          onClick={() => game?.scrollToNearestContent()}
          style={{
            position: "fixed",
            bottom: 24,
            left: "50%",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 16px",
            borderRadius: 999,
            background: palette.panel,
            border: `1px solid ${palette.panelBorder}`,
            color: palette.panelText,
            backdropFilter: "blur(8px)",
            fontSize: 13,
            cursor: "pointer",
            zIndex: 20,
          }}
        >
          <Compass size={16} />
          Scroll back to content
        </button>
      )}

      <ToastStack notices={notices} onDismiss={dismissNotice} />

      {aiOpen && game && (
        <AiPanel
          game={game}
          roomId={roomId}
          palette={palette}
          selectionCount={selectionCount}
          selectionKey={selectionKey}
          aiUndoable={aiUndoable}
          viewport={size}
          avoid={aiAvoid}
          dock={aiDock}
          onDock={setAiDock}
          toolbar={toolbarRect}
          onClose={() => setAiOpen(false)}
          request={aiRequest}
          onRequestTaken={takeAiRequest}
        />
      )}

      <TopRightCorner
        avoid={toolbarRect}
        onPlaced={setCornerRect}
        below={
          game && (
            <>
              {found && <FoundNote game={game} ids={found} palette={palette} onDismiss={dismissFound} quiet={readingBoard} />}
              <ChangesNote game={game} roomId={roomId} palette={palette} onSummarise={summariseChanges} quiet={found !== null || readingBoard} />
            </>
          )
        }
      >
        <StickyNote roomId={roomId} open={noteOpen} onOpenChange={setNoteOpen} palette={palette} />
        <BoardPeople roomId={roomId} connection={connection} palette={palette} />
      </TopRightCorner>

      <TopBar
        selectedTool={selectedTool}
        setSelectedTool={setSelectedTool}
        selectedColor={selectedColor}
        setSelectedColor={setSelectedColor}
        selectedFont={selectedFont}
        setSelectedFont={setSelectedFont}
        onClear={handleClear}
        aiUndoable={aiUndoable}
        onUndoAi={() => game?.undoLastGeneration()}
        aiOpen={aiOpen}
        onToggleAi={() => setAiOpen((open) => !open)}
        onPickImage={() => fileInputRef.current?.click()}
        zoom={camera.zoom}
        onZoomIn={() => game?.zoomBy(1.2)}
        onZoomOut={() => game?.zoomBy(1 / 1.2)}
        onResetView={() => game?.resetView()}
        onZoomToFit={() => game?.zoomToFit()}
        onExport={handleExport}
        exporting={exporting}
        reading={readingBoard}
        onToggleReading={speaker() ? toggleReading : null}
        gridOn={gridOn}
        onToggleGrid={() => game?.toggleGrid()}
        noteOpen={noteOpen}
        onToggleNote={() => setNoteOpen((o) => !o)}
        themeChoice={choice}
        onCycleTheme={cycle}
        viewport={size}
        onPlaced={setToolbarRect}
      />
    </div>
  );
}

/**
 * The board as a list a screen reader can step through, out of sight. Not a
 * live region: one would read every change out while other people draw.
 * `lines` only changes when its text does, so that is when this renders.
 */
const BoardText = memo(function BoardText({ lines }: { lines: BoardLine[] }) {
  return (
    <section aria-label="This board as text" className="sr-only">
      <ul>
        {lines.map((line, i) => (
          <li key={i}>{line.text}</li>
        ))}
      </ul>
    </section>
  );
});

/**
 * The top-right corner: your note's chip beside the faces of the people on the
 * board, each opening downwards from the corner's right edge. Moves out from
 * under the toolbar when it is docked over the corner.
 */
function TopRightCorner({
  avoid,
  onPlaced,
  below,
  children,
}: {
  avoid: DOMRect | null;
  onPlaced: (rect: DOMRect) => void;
  /** under the row, right-aligned: the search note and the changes note */
  below?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<CSSProperties>({});

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !avoid) return;
    const place = () =>
      setPlaced(clearOfToolbar(avoid, { width: el.offsetWidth, height: el.offsetHeight }, window.innerWidth, DOCK_MARGIN));
    place();
    // the chip and the faces come and go, which changes how much of the corner it covers
    const resized = new ResizeObserver(place);
    resized.observe(el);
    return () => resized.disconnect();
  }, [avoid]);

  // where it ended up, so the AI panel can keep clear of it
  useLayoutEffect(() => {
    if (ref.current) onPlaced(ref.current.getBoundingClientRect());
  }, [placed, onPlaced]);

  return (
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: DOCK_MARGIN,
        right: DOCK_MARGIN,
        zIndex: 30,
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 8,
        ...placed,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>{children}</div>
      {below}
    </div>
  );
}

const THEME_LABEL: Record<ThemeChoice, string> = {
  system: "Theme: following your browser",
  light: "Theme: light",
  dark: "Theme: dark",
};

function TopBar({
  selectedTool,
  setSelectedTool,
  selectedColor,
  setSelectedColor,
  selectedFont,
  setSelectedFont,
  onClear,
  aiUndoable,
  onUndoAi,
  aiOpen,
  onToggleAi,
  onPickImage,
  zoom,
  onZoomIn,
  onZoomOut,
  onResetView,
  onZoomToFit,
  onExport,
  exporting,
  reading,
  onToggleReading,
  gridOn,
  onToggleGrid,
  noteOpen,
  onToggleNote,
  themeChoice,
  onCycleTheme,
  viewport,
  onPlaced,
}: {
  selectedTool: Tool;
  setSelectedTool: (s: Tool) => void;
  selectedColor: ColorName;
  setSelectedColor: (c: ColorName) => void;
  selectedFont: string;
  setSelectedFont: (family: string) => void;
  onClear: () => void;
  /** AI generations this tab can take back; the undo control shows while above 0 */
  aiUndoable: number;
  onUndoAi: () => void;
  aiOpen: boolean;
  onToggleAi: () => void;
  onPickImage: () => void;
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetView: () => void;
  onZoomToFit: () => void;
  onExport: (format: ExportFormat) => void;
  reading: boolean;
  /** null in a browser that can't speak */
  onToggleReading: (() => void) | null;
  exporting: boolean;
  gridOn: boolean;
  onToggleGrid: () => void;
  noteOpen: boolean;
  onToggleNote: () => void;
  themeChoice: ThemeChoice;
  onCycleTheme: () => void;
  viewport: { w: number; h: number };
  /** where the bar ended up, each time it settles after a move or resize */
  onPlaced: (rect: DOMRect) => void;
}) {
  const { theme } = useTheme();

  // a row along the top or bottom, a column down a side: same buttons, same order
  const {
    ref: barRef,
    dock,
    vertical,
    dragging,
    style: docked,
    grip,
  } = useDock<HTMLDivElement>({ initial: { edge: "top", offset: DOCK_MARGIN }, viewport, onPlaced });
  const palette = THEMES[theme];
  const iconProps = {
    color: palette.panelMuted,
    activeColor: palette.accent,
    activeBackground: palette.panelBorder,
  };

  // each group button shows the tool in use from its family, or the last one picked there
  const [lastPicked, setLastPicked] = useState<Record<string, Tool>>(() => ({
    pencil: lastPencil(),
    box: "rect",
    round: "circle",
    arrow: "slantArrow",
  }));
  // the pencil button arms whichever pencil this browser used last
  useEffect(() => {
    try {
      localStorage.setItem(PENCIL_KEY, lastPicked.pencil!);
    } catch {
      // private browsing: the pick lasts until the tab closes
    }
  }, [lastPicked.pencil]);
  // a group's menu was positioned against the bar, so it closes when the bar moves
  const closeKey = `${dock.edge}:${dock.offset}:${viewport.w}x${viewport.h}`;
  const menuProps = { edge: dock.edge, bar: barRef, closeKey, palette, iconProps };

  function toolGroup(family: string, items: GroupItem<Tool>[], hint: string, menuLabel: string) {
    const current = items.some((i) => i.id === selectedTool) ? selectedTool : lastPicked[family]!;
    return (
      <ToolGroup
        items={items}
        current={current}
        active={selectedTool === current}
        onPress={() => setSelectedTool(current)}
        onPick={(tool) => {
          setLastPicked((picked) => ({ ...picked, [family]: tool }));
          setSelectedTool(tool);
        }}
        title={`${items.find((i) => i.id === current)!.label} - ${hint}`}
        menuLabel={menuLabel}
        {...menuProps}
      />
    );
  }

  return (
    <div
      ref={barRef}
      style={{
        ...docked,
        display: "flex",
        // Every tool in a line is wider than a narrow window, and taller than
        // a laptop screen: the bar wraps onto a second line, so no button is
        // ever out of view. Down a side it is a row in vertical writing, as a
        // flex column that wraps doesn't widen its own box.
        flexWrap: "wrap",
        writingMode: vertical ? "vertical-lr" : undefined,
        // sized by its tools and the screen, never by where along the edge it sits
        ...(vertical
          ? { height: "max-content", maxHeight: `calc(100vh - ${DOCK_MARGIN * 2}px)` }
          : { width: "max-content", maxWidth: `calc(100vw - ${DOCK_MARGIN * 2}px)` }),
        // above the bottom-centre "scroll back" pill (20) when docked at the bottom
        zIndex: 30,
        // between lines, then between tools
        gap: "6px 12px",
        background: palette.panel,
        border: `1px solid ${palette.panelBorder}`,
        color: palette.panelText,
        padding: 8,
        borderRadius: 12,
        backdropFilter: "blur(8px)",
        alignItems: "center",
      }}
    >
      <button
        type="button"
        aria-label="Move the toolbar: drag it to any edge, or press an arrow key"
        title="Drag to move the toolbar"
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
        {vertical ? <GripHorizontal size={16} /> : <GripVertical size={16} />}
      </button>

      {/* Tools. Each group wraps too, or one wider than a phone would still run off. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {toolGroup("pencil", PENCIL_TOOLS, "click for the other pencil", "Pencils")}
        {/* the shapes: each button arms the one shown and opens its family */}
        {toolGroup("box", BOX_TOOLS, "click for more shapes", "Rectangle shapes")}
        {toolGroup("round", ROUND_TOOLS, "click for more shapes", "Round shapes")}
        {toolGroup("arrow", ARROW_TOOLS, "click for lines and other arrows", "Lines and arrows")}
        <ToolGroup
          items={FONT_ITEMS}
          current={selectedFont}
          active={selectedTool === "text"}
          onPress={() => setSelectedTool("text")}
          onPick={(family) => {
            setSelectedFont(family);
            setSelectedTool("text");
          }}
          icon={<Type size={20} />}
          title={`Text (${FONT_ITEMS.find((f) => f.id === selectedFont)?.label ?? "Sans"}) - click for fonts`}
          menuLabel="Fonts"
          {...menuProps}
        />
        <IconButton
          onClick={() => setSelectedTool("eraser")}
          activated={selectedTool === "eraser"}
          icon={<Eraser size={20} />}
          title="Eraser"
          {...iconProps}
        />
        <IconButton
          onClick={onPickImage}
          activated={false}
          icon={<ImageIcon size={20} />}
          title="Add an image - or just paste or drop one"
          {...iconProps}
        />
        <IconButton
          onClick={() => setSelectedTool("hand")}
          activated={selectedTool === "hand"}
          icon={<Hand size={20} />}
          title="Pan the board - or hold space with any tool"
          {...iconProps}
        />
        <IconButton
          onClick={() => setSelectedTool("select")}
          activated={selectedTool === "select"}
          icon={<MousePointer2 size={20} />}
          title="Select"
          {...iconProps}
        />
      </div>

      <Divider color={palette.panelBorder} vertical={vertical} />

      {/* Colours: names, drawn in this theme's version of each */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
        {COLOR_NAMES.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => setSelectedColor(name)}
            style={{
              width: 24,
              height: 24,
              borderRadius: 12,
              background: palette.colors[name],
              border:
                selectedColor === name
                  ? `2px solid ${palette.panelText}`
                  : `2px solid ${palette.panelBorder}`,
              cursor: "pointer",
              padding: 0,
            }}
            aria-label={name}
            aria-pressed={selectedColor === name}
            title={name}
          />
        ))}
      </div>

      <Divider color={palette.panelBorder} vertical={vertical} />

      {/* On an infinite canvas being lost is a real state, and the only clue
          that you are is the zoom. The readout is the reset button, so the
          way out is where you were already looking. */}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 2 }}>
        <IconButton
          onClick={onZoomOut}
          activated={false}
          icon={<Minus size={16} />}
          title="Zoom out"
          {...iconProps}
        />
        <button
          type="button"
          onClick={onResetView}
          title="Reset the view"
          style={{
            minWidth: 52,
            padding: "4px 6px",
            background: "transparent",
            border: "none",
            borderRadius: 8,
            color: palette.panelText,
            fontSize: 12,
            fontVariantNumeric: "tabular-nums",
            cursor: "pointer",
            // the one tool with words: they stay level down a side
            writingMode: "horizontal-tb",
          }}
        >
          {Math.round(zoom * 100)}%
        </button>
        <IconButton
          onClick={onZoomIn}
          activated={false}
          icon={<Plus size={16} />}
          title="Zoom in"
          {...iconProps}
        />
        <IconButton
          onClick={onZoomToFit}
          activated={false}
          icon={<Maximize size={16} />}
          title="Fit everything on screen"
          {...iconProps}
        />
      </div>

      <Divider color={palette.panelBorder} vertical={vertical} />

      <IconButton
        onClick={onToggleGrid}
        activated={gridOn}
        icon={<Grid2x2 size={20} />}
        title={gridOn ? "Hide the grid" : "Show the grid"}
        {...iconProps}
      />

      <IconButton
        onClick={onToggleNote}
        activated={noteOpen}
        icon={<NoteIcon size={20} />}
        title={noteOpen ? "Hide your note" : "Your note (only you can see it)"}
        {...iconProps}
      />

      <ToolGroup
        items={EXPORT_ITEMS}
        active={exporting}
        onPress={() => {}}
        onPick={onExport}
        icon={<FileDown size={20} />}
        title={exporting ? "Exporting…" : "Export the board, or the selection"}
        menuLabel="Export"
        {...menuProps}
      />

      {onToggleReading && (
        <IconButton
          onClick={onToggleReading}
          activated={reading}
          icon={reading ? <Square size={20} /> : <Volume2 size={20} />}
          title={reading ? "Stop reading" : "Read the board aloud, or the selection"}
          {...iconProps}
        />
      )}

      <IconButton
        onClick={onCycleTheme}
        activated={themeChoice !== "system"}
        icon={
          themeChoice === "system" ? (
            <Monitor size={20} />
          ) : themeChoice === "light" ? (
            <Sun size={20} />
          ) : (
            <Moon size={20} />
          )
        }
        title={THEME_LABEL[themeChoice]}
        color={palette.panelMuted}
        activeColor={palette.panelText}
        activeBackground={palette.panelBorder}
      />

      <IconButton
        onClick={onToggleAi}
        activated={aiOpen}
        icon={<Sparkles size={20} />}
        title="Ask ChalkLine AI (/)"
        {...iconProps}
      />

      {aiUndoable > 0 && (
        <IconButton
          onClick={onUndoAi}
          activated={false}
          icon={<Undo2 size={20} />}
          title={`Undo the last AI generation (${aiUndoable} left)`}
          {...iconProps}
        />
      )}

      <IconButton
        onClick={onClear}
        activated={false}
        icon={<Trash2 size={20} />}
        title="Clear the board"
        {...iconProps}
      />
    </div>
  );
}

type GroupItem<T extends string> = { id: T; label: string; icon: ReactNode };

/** Lucide has no parallelogram or sphere; these follow its 24px grid and stroke. */
function ShapeIcon({ children }: { children: ReactNode }) {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

const PENCIL_KEY = "chalkline:pencil";

/** The pencil this browser picked last. The plain one until the smart pencil is chosen. */
function lastPencil(): Tool {
  try {
    return localStorage.getItem(PENCIL_KEY) === "smartPencil" ? "smartPencil" : "pencil";
  } catch {
    return "pencil";
  }
}

/** The smart pencil draws the same way, then tidies what is clearly a shape. No AI in it. */
const PENCIL_TOOLS: GroupItem<Tool>[] = [
  { id: "pencil", label: "Pencil", icon: <Pencil size={20} /> },
  { id: "smartPencil", label: "Smart pencil: tidies a circle, rectangle, rhombus, triangle, line or arrow", icon: <PencilRuler size={20} /> },
];

/** Rectangle and the outlines drawn in a rectangle's box, in menu order. */
const BOX_TOOLS: GroupItem<Tool>[] = [
  { id: "rect", label: "Rectangle", icon: <RectangleHorizontalIcon size={20} /> },
  { id: "rhombus", label: "Rhombus", icon: <Diamond size={20} /> },
  { id: "parallelogram", label: "Parallelogram", icon: <ShapeIcon><path d="M7 5h14l-4 14H3z" /></ShapeIcon> },
  { id: "triangle", label: "Triangle", icon: <Triangle size={20} /> },
];

/** Circle and its relatives. The cylinder is stored in a box like the rectangle; it is grouped here by look. */
const ROUND_TOOLS: GroupItem<Tool>[] = [
  { id: "circle", label: "Circle", icon: <Circle size={20} /> },
  { id: "cylinder", label: "Cylinder", icon: <Cylinder size={20} /> },
  {
    id: "sphere",
    label: "Sphere",
    icon: <ShapeIcon><circle cx="12" cy="12" r="9" /><path d="M3 12a9 3 0 0 0 18 0" /></ShapeIcon>,
  },
];

/** The line and arrow tools, in menu order. "arrow" is the elbow arrow. */
const ARROW_TOOLS: GroupItem<Tool>[] = [
  { id: "line", label: "Line", icon: <Minus size={20} /> },
  { id: "slantArrow", label: "Slant arrow", icon: <MoveUpRight size={20} /> },
  { id: "straightArrow", label: "Straight arrow", icon: <MoveRight size={20} /> },
  { id: "arrow", label: "Elbow arrow", icon: <CornerDownRight size={20} /> },
];

type ExportFormat = "pdf" | "mermaid" | "plantuml";
type TextFormat = Exclude<ExportFormat, "pdf">;
const TEXT_FORMATS = {
  mermaid: { title: "Mermaid", extension: "mmd", write: toMermaid },
  plantuml: { title: "PlantUML", extension: "puml", write: toPlantUml },
} as const;
const EXPORT_ITEMS: GroupItem<ExportFormat>[] = [
  { id: "pdf", label: "PDF", icon: <FileDown size={20} /> },
  { id: "mermaid", label: "Mermaid", icon: <Workflow size={20} /> },
  { id: "plantuml", label: "PlantUML", icon: <FileCode2 size={20} /> },
];

/** Each font shown as "Aa" set in itself. */
const FONT_ITEMS: GroupItem<string>[] = FONTS.map((f) => ({
  id: f.family,
  label: f.label,
  icon: (
    <span aria-hidden style={{ fontFamily: f.family, fontSize: 15, lineHeight: "20px", width: 24, textAlign: "center" }}>
      Aa
    </span>
  ),
}));

/**
 * One toolbar button standing for a family of options: shapes, arrows, fonts.
 * Pressing it arms the one shown and opens an icon-only menu of the family;
 * picking from the menu makes that the one shown.
 *
 * The menu is fixed and portalled, because the bar's backdrop-filter and
 * side-docked scrolling would clip it. It closes when `closeKey` changes,
 * since its position was measured against where the bar was.
 */
function ToolGroup<T extends string>({
  items,
  current,
  active,
  onPress,
  onPick,
  title,
  menuLabel,
  icon,
  edge,
  bar,
  closeKey,
  palette,
  iconProps,
}: {
  items: GroupItem<T>[];
  /** the option shown on the button and checked in the menu; none for a menu of actions, which shows their names */
  current?: T;
  active: boolean;
  onPress: () => void;
  onPick: (id: T) => void;
  title: string;
  menuLabel: string;
  /** the button's icon, when it should not be the current option's */
  icon?: ReactNode;
  edge: Edge;
  /** the bar this button sits in: its menu opens past the whole of it */
  bar: RefObject<HTMLElement | null>;
  closeKey: string;
  palette: Palette;
  iconProps: { color: string; activeColor: string; activeBackground: string };
}) {
  // where the menu is open (fixed position), or null when closed
  const [menuAt, setMenuAt] = useState<CSSProperties | null>(null);
  const buttonRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const shown = items.find((i) => i.id === current) ?? items[0]!;

  useEffect(() => setMenuAt(null), [closeKey]);

  useEffect(() => {
    if (!menuAt) return;
    (menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? menuRef.current?.querySelector("button"))?.focus();
    const close = (e: PointerEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        buttonRef.current?.querySelector("button")?.focus();
      } else if (menuRef.current?.contains(e.target as Node) || buttonRef.current?.contains(e.target as Node)) {
        return;
      }
      setMenuAt(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [menuAt]);

  return (
    <>
      <div ref={buttonRef} style={{ position: "relative", display: "grid" }}>
        <IconButton
          onClick={() => {
            onPress();
            setMenuAt(menuAt ? null : menuPosition(buttonRef.current!, bar.current!, edge));
          }}
          activated={active}
          icon={icon ?? shown.icon}
          title={title}
          expanded={menuAt !== null}
          {...iconProps}
        />
        {/* the corner mark says "there is more behind this button" */}
        <span
          aria-hidden
          style={{
            position: "absolute",
            right: 5,
            bottom: 5,
            borderLeft: "4px solid transparent",
            borderBottom: `4px solid ${palette.panelMuted}`,
            pointerEvents: "none",
          }}
        />
      </div>
      {menuAt &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={menuLabel}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const buttons = [...e.currentTarget.querySelectorAll("button")];
              const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[(i + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
            }}
            style={{
              position: "fixed",
              ...menuAt,
              zIndex: 31,
              display: "flex",
              flexDirection: "column",
              gap: 2,
              padding: 6,
              background: palette.panel,
              border: `1px solid ${palette.panelBorder}`,
              borderRadius: 12,
              backdropFilter: "blur(8px)",
              color: palette.panelText,
            }}
          >
            {items.map((item) => {
              const actions = current === undefined;
              const on = !actions && item.id === shown.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role={actions ? "menuitem" : "menuitemradio"}
                  aria-checked={actions ? undefined : on}
                  // a tool's icon only on screen, an action's name beside it; the name stays for hover and screen readers
                  aria-label={item.label}
                  title={actions ? undefined : item.label}
                  onClick={() => {
                    onPick(item.id);
                    setMenuAt(null);
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 10,
                    padding: actions ? "8px 14px 8px 10px" : 8,
                    border: "none",
                    borderRadius: actions ? 8 : 999,
                    background: on ? palette.panelBorder : "transparent",
                    color: on ? palette.accent : palette.panelText,
                    font: "inherit",
                    fontSize: 14,
                    lineHeight: actions ? "20px" : 0,
                    cursor: "pointer",
                  }}
                >
                  {item.icon}
                  {actions && <span style={{ flex: 1, textAlign: "left" }}>{item.label}</span>}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

/**
 * Where a group's menu opens: just past the whole bar, which may be more
 * than one line deep, on the side away from the screen edge it is docked to.
 * Along the bar it lines up with its button, from whichever end keeps it on
 * screen.
 */
function menuPosition(button: HTMLElement, bar: HTMLElement, edge: Edge): CSSProperties {
  const [r, b] = [button.getBoundingClientRect(), bar.getBoundingClientRect()];
  const gap = 5;
  const along =
    edge === "top" || edge === "bottom"
      ? r.left + r.right < window.innerWidth ? { left: r.left } : { right: window.innerWidth - r.right }
      : r.top + r.bottom < window.innerHeight ? { top: r.top } : { bottom: window.innerHeight - r.bottom };
  if (edge === "top") return { ...along, top: b.bottom + gap };
  if (edge === "bottom") return { ...along, bottom: window.innerHeight - b.top + gap };
  if (edge === "left") return { ...along, left: b.right + gap };
  return { ...along, right: window.innerWidth - b.left + gap };
}


/** Runs across the bar: an upright rule in a row, a flat one in a column. */
function Divider({ color, vertical }: { color: string; vertical: boolean }) {
  return <div style={vertical ? { width: 24, height: 1, background: color } : { width: 1, height: 24, background: color }} />;
}
