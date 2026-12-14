import { Tool } from "@/component/Canvas";
import { BoardGoneError, getExistingShapes } from "./http";
import type { OutgoingMessage, RoomConnection, ServerMessage } from "./connection";
import { isDrawable } from "./shapeGuard";
import { imageUrl, uploadImage, unsupportedReason, UploadError } from "./images";
import { DEFAULT_COLOR, resolveColor, THEMES, type ThemeName } from "./theme";
import { SELECT_TOLERANCE, ERASER_RADIUS, DEFAULT_FONT_FAMILY, DEFAULT_FONT_SIZE, LINE_HEIGHT, ShapeRenderer, type Fill, type Point } from "./renderer";
import { withWords, wordsOf, WORDS_CHARS, WORDS_ITEMS } from "./words";
import { labelArea, minLabelWidth, type Labelled } from "./labels";
import { circleFromDrag, elbowPoints, RECT_KINDS, simplifyStroke, straightPoints, type RectKind } from "./routing";
import { paintShapes } from "./scene";
import { popLive, type Generation } from "./generations";
import type { GenerationResult, TidyBox } from "./http";
import { isIdentity, tidy, type Resize, type TidyOp } from "./tidy";
import { clearSpot, freeArea, takenNear, type Area } from "./placement";
import { follow, followersOf, type Follower } from "./follow";
import { isDoubleTap, pinch, TAP_SLOP, type Press } from "./gesture";
import { recognise } from "./recognise";
import { notesOf, type Note } from "./handwriting";
import { diagramOf, type Diagram } from "./diagram";
import { digestOf, type BoardDigest } from "./digest";
import {
  renderShapesToBlob,
  type BoardRender,
  type ExportScope,
} from "./exportBoard";
import {
  cameraCentredOn,
  cameraFitting,
  gridSpacing,
  IDENTITY_CAMERA,
  screenLengthToWorld,
  toScreen,
  toWorld,
  visibleWorldBounds,
  zoomAt,
  type Camera,
} from "./camera";
import {
  HANDLE_GRAB,
  MIN_SIZE,
  boundsBetween,
  boundsOf,
  boundsUnion,
  forgetMeasuredBounds,
  handleAt,
  handlesOf,
  hitTest,
  hitTestInside,
  isDegenerate,
  roundShape,
  OPPOSITE,
  scale,
  scaleFactors,
  shapesInBounds,
  translate,
  type Bounds,
  type Corner,
} from "./hitTest";

/** The cursor that shows which way a grip will stretch the selection. */
const RESIZE_CURSOR: Record<Corner, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

/** how long a newly drawn shape keeps its fading pad, in ms */
const APPEAR_MS = 450;
/** how strong the pad behind a highlighted shape is: fainter than a fresh appearance */
const HIGHLIGHT_ALPHA = 0.16;

/** drop a remote live stroke after this long without a new point */
const REMOTE_STROKE_TTL_MS = 15_000;

/** how often pencil points are sent, in ms */
const STROKE_SEND_MS = 30;

/** Margin (screen px) past the viewport where shapes are still painted: covers strokes, arrowheads and the appear pad. */
const CULL_MARGIN = 64;

/** Server limits, mirrored so we never send what will be refused. Keep in step with packages/common/src/protocol.ts. */
const MAX_POINTS = 10_000;
const MAX_BATCH = 2000;
const MAX_STROKE_POINTS = 256;

/** Max JSON chars per batched message; larger selections are split. */
const MAX_BATCH_CHARS = 512 * 1024;

/** Max messages held during a load before reloading instead. */
const MAX_BACKLOG = 5000;

/** Unsaved changes an Undo may add strokes to: under the 500 writes the socket server queues for a board (MAX_PENDING_WRITES). */
const MAX_UNSAVED = 400;

/** What the smart pencil says a stroke became, by shape type or rect kind. */
const SNAP_NAMES: Record<string, string> = {
  circle: "a circle",
  rect: "a rectangle",
  rhombus: "a rhombus",
  triangle: "a triangle",
  line: "a line",
  arrow: "an arrow",
};

/** In development, what the smart pencil measured on each stroke: how a snap that went wrong gets understood. */
const SNAP_LOG = process.env.NODE_ENV === "development" ? (line: string) => console.info("[smart pencil]", line) : undefined;

/* ────────────────────────────────────────────────────────────────────────────
 * Types
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Everything that can live on a board.
 *
 * `color` holds a palette name ("ink", "blue"), not a hex value - what it looks
 * like is decided at paint time, which is how a theme switch restyles drawings
 * made months ago. `id` is minted by the client, so an echo of our own shape
 * arrives with a name we already know.
 *
 * pencil, line and arrow share one structure on purpose: three types, one list
 * of points, so hit-testing and transforms can be written once for all three.
 */
export type Shape =
  // `kind` draws a different outline in the same geometry; absent is the plain shape.
  // `label` is the words inside, laid out by draw/labels.ts; `fill` only comes from the AI (absent is hatched)
  | { type: "rect"; x: number; y: number; width: number; height: number; color: string; id: string; kind?: RectKind; label?: string; fill?: Fill }
  | { type: "circle"; centerX: number; centerY: number; radius: number; color: string; id: string; kind?: "sphere"; label?: string; fill?: Fill }
  | { type: "pencil"; points: Point[]; color: string; id: string  }
  // line and arrow are polylines: two points for a straight run, three for an
  // elbow. Identical shapes, so one is convertible to the other later.
  // `dashed` only comes from the AI (sequence diagrams); nothing here sets it
  | { type: "line"; points: Point[]; color: string; id: string; dashed?: boolean }
  | { type: "arrow"; points: Point[]; color: string; id: string; dashed?: boolean }
  // x,y is the top-left of the first line, matching the editor overlay's box.
  // Size and family are stored per shape: they cannot be recovered from the
  // string later, and export and hit-testing will both need them.
  | { type: "text"; x: number; y: number; text: string; fontSize: number; fontFamily: string; color: string; id: string }
  // An uploaded picture. `hash` is the SHA-256 of its bytes, which is both the
  // storage key and the cache key - the pixels are never carried on the wire
  // or in the database, only this name for them. That is why an image shape
  // syncs through the same message as every other shape, with no protocol
  // work: collaborators resolve the hash to bytes themselves.
  //
  // `color` is unused but kept so the union stays uniform for callers that
  // read it generically.
  | { type: "image"; x: number; y: number; width: number; height: number; hash: string; color: string; id: string };

/**
 * A stroke someone else is drawing right now. Held only until their finished
 * shape arrives, then dropped in favour of the saved version. Never persisted.
 */
type RemoteStroke = { color: string; points: Point[]; seenAt: number };
/**
 * React's cue to open a text editor.
 *
 * `at` is a **world** point, like everything else stored. The editor is a
 * real <textarea> and has to be positioned in screen pixels, but that
 * conversion belongs to React, which knows the camera and can redo it when
 * the board is panned or zoomed mid-edit. Sending a screen point here would
 * freeze the editor to where the board happened to be when it opened.
 */
/** A text to write or edit at `at`; with `box`, that box's or circle's words, centred on `at` and wrapped at `width`. */
export type TextRequest = { at: Point; shape?: Extract<Shape, { type: "text" }>; box?: Labelled; width?: number };
/* ────────────────────────────────────────────────────────────────────────────
 * Helpers
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * A v4 UUID for a new shape.
 *
 * crypto.randomUUID() only exists in a secure context, so it is undefined when
 * the app is opened over plain http on a LAN address - a phone on the same
 * wifi, say. getRandomValues works everywhere, so the fallback builds the same
 * thing by hand rather than letting ids come out undefined.
 */
function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A Set that reports its size whenever it changes, so React can follow the selection. */
class WatchedSet<T> extends Set<T> {
  onChange: ((size: number) => void) | null = null;

  override add(value: T) {
    const fresh = !this.has(value);
    super.add(value);
    if (fresh) this.onChange?.(this.size);
    return this;
  }

  override delete(value: T) {
    const removed = super.delete(value);
    if (removed) this.onChange?.(this.size);
    return removed;
  }

  override clear() {
    const had = this.size > 0;
    super.clear();
    if (had) this.onChange?.(0);
  }
}

/** How match_size may resize a shape: rects stretch, circles and images keep their proportions. */
function resizeOf(shape: Shape): Resize {
  if (shape.type === "rect") return "stretch";
  return shape.type === "circle" || shape.type === "image" ? "uniform" : "none";
}

/**
 * Whether a key event belongs to a text field rather than to the board.
 *
 * contentEditable is included because a rich-text editor is not an <input> but
 * still owns every keystroke while it has focus.
 */
function isTypingTarget(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Game
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * One board: the shapes on it, the socket that syncs them, and the mouse.
 *
 * Deliberately framework-free - React owns *what* the settings are (tool,
 * colour, theme) and pushes them in through setters; this class owns the
 * drawing. It never reads React state and never calls back into it, with one
 * exception: text needs a real DOM editor, so React registers a callback.
 *
 * Rendering is immediate-mode: there are no retained objects, only a list of
 * shapes and a full repaint. So anything that changes what should be on screen
 * has to call repaint() - the browser will not do it for you.
 */
export class Game {
  /* ── canvas ─────────────────────────────────────────────────────────── */
  private canvas: HTMLCanvasElement;
  private renderer: ShapeRenderer;
  /* ── the board ──────────────────────────────────────────────────────── */
  private roomId: string;
  private existingShapes: Shape[];
  /** every shape id we already hold, so an echo of our own shape is a no-op */
  private shapeIds: Set<string> = new Set();
  /** other people's in-flight pencil strokes, keyed by their stroke id */
  private remoteStrokes: Map<string, RemoteStroke> = new Map();

  /* ── settings, pushed in from the toolbar ───────────────────────────── */
  private selectedTool: Tool = "circle";
  /** a palette name, not a hex: what it looks like is decided at paint time */
  private currentColor: string = DEFAULT_COLOR;
  private theme: ThemeName = "dark";

  /* ── the drag in progress ───────────────────────────────────────────── */
  private clicked: boolean;
  /**
   * Where the current drag began, in **world** coordinates.
   *
   * World, not screen, because every delta computed from it is compared
   * against shape geometry, which is world. Mixing the two gives a delta that
   * is right at zoom 1 and quietly wrong everywhere else - the signature bug
   * of adding a camera to code that did not have one.
   */
  private start: Point = { x: 0, y: 0 };
  /** points collected since the pencil went down */
  private currentStroke: Point[] = [];
  /** names the stroke being drawn, so receivers can drop their live copy */
  private currentStrokeId: string | null = null;
  /** the smart pencil's latest shape and the stroke it was read from, for Undo */
  private lastSnap: { shapeId: string; stroke: Shape } | null = null;
  /** where the eraser was on the previous move, so its path can be sampled */
  private lastErasePoint: Point | null = null;
  /** the cursor, tracked while the eraser is active so its reach can be drawn */
  private cursor: Point | null = null;
  /** the text shape open in the editor, hidden from the canvas until it closes */
  private editingId: string | null = null;
  /* ── the appear animation ───────────────────────────────────────────── */
  /** shape id -> when it appeared, so a fading pad can be drawn behind it */
  private appearing: Map<string, number> = new Map();
  /** shapes with a steady pad behind them: what changed since your last visit */
  private highlighted: ReadonlySet<string> = new Set();
  /** pending animation-frame handle, if a repaint is scheduled */
  private frame: number | null = null;
  /** Last pointer position (world). paint() draws the in-progress shape from this. */
  private pointer: Point | null = null;
  /**
   * Where the board is being looked at from.
   *
   * View state, not board state: it is never sent, never stored, and every
   * person in a room has their own. Shapes are stored in world coordinates
   * and know nothing about it.
   *
   * Starts at the identity, which is exactly how the board behaved before a
   * camera existed - so coordinates saved then are already world coordinates
   * and nothing needs migrating.
   */
  private camera: Camera = IDENTITY_CAMERA;
  /** whether the background grid is drawn; purely a view preference */
  private showGrid = true;
  /** set by React, so the toolbar button can show the current state */
  private onGridChange: ((on: boolean) => void) | null = null;
  /**
   * A pan in progress: where the pointer was last, in screen pixels.
   *
   * Screen, unlike every other drag in this file, and deliberately. Panning
   * should move the board exactly as far as the hand moves, which is a screen
   * distance - converting it to world first and back would make the board
   * drift relative to the cursor at any zoom but 1.
   */
  private panFrom: Point | null = null;
  /** Held space turns any drag into a pan, as in every other canvas tool. */
  private spaceHeld = false;
  /** set by React; lets the toolbar show the zoom and offer a reset */
  private onCameraChange: ((camera: Camera) => void) | null = null;
  /**
   * set by React; fires when the board goes out of view, or comes back.
   *
   * Pushed rather than polled because it changes for two unrelated reasons -
   * the camera moving, and the shapes themselves changing - and React has no
   * way to know about the second.
   */
  private onContentVisibilityChange: ((visible: boolean) => void) | null = null;
  /** last value sent, so the callback only fires on a real change */
  private contentVisible = true;

  /* ── selection and dragging ─────────────────────────────────────────── */
  /**
   * Ids of the selected shapes, each outlined and moved together.
   *
   * A set rather than an array: selecting is idempotent, shift-click toggles,
   * and membership is asked far more often than order matters. Nothing here
   * implies the shapes still exist - a shape deleted elsewhere leaves its id
   * behind until forgetShape or the sweep in paint() removes it.
   */
  private selectedIds = new WatchedSet<string>();
  /**
   * The selected shape exactly as it was when a drag began, or null when no
   * drag is in progress.
   *
   * A deep clone, so translating never writes through to the shape still in
   * existingShapes. Each move computes the new position from this original and
   * the total offset since mousedown, rather than nudging the live shape by
   * per-move deltas - those accumulate rounding error, and a dropped mousemove
   * would leave the shape permanently offset.
   *
   * Separate from selectedIds because the two outlive different things: shapes
   * stay selected after mouseup, but are no longer being dragged. Empty means
   * no drag is in progress.
   */
  private dragOriginals: Map<string, Shape> = new Map();

  /* ── mouse, pen and touch ───────────────────────────────────────────── */
  /** the one pointer driving the tool, or null when none is down */
  private activePointer: number | null = null;
  /** the press that pointer began with; kept after it lifts, as the last press says finger, pen or mouse */
  private lastDown: PointerEvent | null = null;
  /** a finger is down and nothing has been done about it yet: it may be the first of two */
  private waiting = false;
  /** fingers down on the canvas, by pointer id: where on screen each was last seen */
  private touches: Map<number, Point> = new Map();
  /** two fingers are panning and zooming; lasts until every finger has lifted */
  private pinching = false;
  /** the last press a finger or pen made, in case the next one makes it a double tap */
  private lastTap: Press | null = null;
  /**
   * The lines and arrows the drag or resize in progress takes along: those
   * with an end on a box being moved. Read from the board when it starts;
   * only consulted while dragOriginals or resizing says one is going on.
   */
  private followers: Follower[] = [];
  /**
   * The resize in progress, or null when no handle is being dragged.
   *
   * Mirrors dragOriginals: a deep clone so scaling never writes through to the
   * shape on the board, and every frame recomputes from it rather than
   * compounding per-frame factors. `anchor` is the opposite corner's position,
   * captured once at mousedown - recomputing it from the shrinking shape would
   * make it chase the cursor.
   */
  private resizing: {
    /** every selected shape as it was when the grip was grabbed */
    originals: Map<string, Shape>;
    corner: Corner;
    anchor: Point;
    /** the selection's box at that moment, which the scale factors divide by */
    bounds: Bounds;
  } | null = null;
  /**
   * The rubber band being dragged across empty canvas, or null.
   *
   * Lives only until mouseup, which turns the area into a selection.
   */
  private marquee: { from: Point; to: Point } | null = null;
  /**
   * shape id -> how it looked before an update we have sent but not yet seen
   * acknowledged.
   *
   * Updates are applied locally first so a drag feels instant, which means a
   * refusal leaves the board disagreeing with the database until a reload.
   * Holding the previous version lets that be put back. Cleared when the
   * server echoes the update, which doubles as the acknowledgement.
   */
  private pendingUpdates: Map<string, Shape> = new Map();
  /**
   * hash -> decoded bitmap, or how far the attempt to get one has got.
   *
   * The canvas is immediate mode: paint() must draw synchronously, so a
   * bitmap either is in memory when the frame runs or it is not. Fetching is
   * kicked off on the first frame that needs it, a placeholder is drawn, and
   * the arrival triggers a repaint.
   *
   * "failed" is recorded rather than retried, because a repaint loop that
   * re-requests a missing object would hammer storage for as long as the shape
   * is on screen.
   */
  private images: Map<string, ImageBitmap | "loading" | "failed"> = new Map();

  /**
   * Loads currently in flight, so one can be waited on.
   *
   * The painting path never waits for anything - it marks a hash "loading",
   * starts a fetch and repaints when it lands. Export cannot work that way:
   * it has exactly one chance to draw, and a hash that is still in flight at
   * that moment becomes a dashed placeholder in the file. So the promise is
   * kept as well as the result, and `ensureImage` hands back the one already
   * running rather than starting a second fetch for the same bytes.
   */
  private imageLoads: Map<string, Promise<void>> = new Map();

  /* ── networking ─────────────────────────────────────────────────────── */
  private connection: RoomConnection;
  /** True while the saved board is being fetched; incoming messages wait in `backlog` (see load()). */
  private loading = true;
  private backlog: ServerMessage[] = [];
  /** load counter, so a stale load can tell it was superseded */
  private loadRun = 0;
  private loadFailures = 0;
  private loadRetry: ReturnType<typeof setTimeout> | null = null;
  /** pencil points not yet sent */
  private strokeOutbox: Point[] = [];
  private strokeTimer: ReturnType<typeof setInterval> | null = null;
  private strokeSweep: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;
  /** set by React; asks it to open a text editor at a point. See setOnTextRequest. */
  private onTextRequest: ((req: TextRequest) => void) | null = null;

  /**
   * set by React; asks it to switch the active tool. See setOnToolChange.
   *
   * The toolbar owns which tool is active, so Game cannot just change it - it
   * can only ask, the same way it asks for a text editor.
   */
  private onToolChange: ((tool: Tool) => void) | null = null;

  /** AI generations this tab can still undo, newest last. See undoLastGeneration. */
  private generations: Generation[] = [];

  /** set by React; told how many generations can be undone. See setOnGenerationsChange. */
  private onGenerationsChange: ((count: number) => void) | null = null;

  /** set by React; shows a message to the person. See setOnNotice. */
  private onNotice: ((message: string, tone: "error" | "info" | "success", action?: { label: string; run: () => void }) => void) | null = null;

  /** set by React; told each time the saved board has been loaded. See setOnLoaded. */
  private onLoaded: (() => void) | null = null;
  private everLoaded = false;

  /* ══════════════════════════════════════════════════════════════════════
   * Lifecycle
   * ══════════════════════════════════════════════════════════════════════ */

  /**
   * `connection` owns the socket and may still be connecting. The board is
   * loaded when it reports the room joined, and again after each reconnect
   * (see load()). `theme` is only the initial value; later changes use setTheme.
   */
  constructor(
    canvas: HTMLCanvasElement,
    roomId: string,
    connection: RoomConnection,
    theme: ThemeName = "dark"
  ) {
    this.canvas = canvas;
    this.renderer = new ShapeRenderer(canvas.getContext("2d")!);
    this.existingShapes = [];
    this.roomId = roomId;
    this.connection = connection;
    this.clicked = false;
    this.theme = theme;
    this.initMouseHandlers();
    // last: attach() can call load() immediately
    this.connection.attach({
      onMessage: (message) => this.receive(message),
      onJoined: () => void this.load(),
    });
  }

  /** Detaches listeners. The connection is closed by its owner. */
  destroy() {
    this.destroyed = true;
    this.connection.detach();
    this.canvas.removeEventListener("pointerdown", this.pointerDownHandler);
    this.canvas.removeEventListener("mousedown", this.panGuard);
    this.canvas.removeEventListener("wheel", this.wheelHandler);
    window.removeEventListener("keydown", this.spaceKeyHandler);
    window.removeEventListener("keyup", this.spaceKeyHandler);
    window.removeEventListener("pointerup", this.pointerUpHandler);
    window.removeEventListener("pointercancel", this.pointerUpHandler);
    this.canvas.removeEventListener("pointermove", this.pointerMoveHandler);
    this.canvas.removeEventListener("dblclick", this.dblClickHandler);
    window.removeEventListener("keydown", this.keyboardHandler)
    document.fonts.removeEventListener("loadingdone", this.fontsLoaded);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    if (this.strokeTimer) clearInterval(this.strokeTimer);
    if (this.strokeSweep) clearTimeout(this.strokeSweep);
    if (this.loadRetry) clearTimeout(this.loadRetry);
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Settings from the toolbar
   * ══════════════════════════════════════════════════════════════════════ */

  setTool(tool: Tool) {
    const wasEraser = this.selectedTool === "eraser";
    const leavingSelect = tool !== "select" && this.selectedIds.size > 0;
    this.selectedTool = tool;

    // A selection belongs to the select tool. Left standing while a drawing
    // tool is active, its outline and grips look like the shape is still
    // live - and the grips are worse than cosmetic, because they are only
    // consulted under the select tool, so they advertise a resize that a
    // click will not perform.
    if (leavingSelect) {
      this.selectedIds.clear();
      this.dragOriginals.clear();
      this.resizing = null;
      this.marquee = null;
    }

    // One assignment, not three: eraser hides the system pointer behind its
    // own ring, select uses the arrow so hovering can swap in grab and resize
    // cursors, and everything else draws, so it gets a crosshair.
    this.canvas.style.cursor = this.spaceHeld ? "grab" : this.cursorForTool();

    // clear the eraser ring when switching away, so it does not linger
    if (wasEraser && tool !== "eraser") {
      this.cursor = null;
    }
    if (leavingSelect || (wasEraser && tool !== "eraser")) {
      this.requestPaint();
    }
  }

  /**
   * Register the callback that opens the text editor. This is the one place
   * Game talks back to React: a canvas cannot take keyboard input, so the
   * overlay has to be a real DOM element that React owns.
   *
   * A setter rather than a constructor argument, so a new callback identity
   * does not rebuild the board.
   */
  setOnTextRequest(cb: (req: TextRequest) => void) {
    this.onTextRequest = cb;
  }

  /**
   * Register how to show a message. Anything the person should know about but
   * cannot see on the canvas goes through here: a refusal from the server, a
   * board that would not load, a shape that failed to save.
   *
   * Without it these only reach the console, where nobody is looking.
   */
  setOnNotice(cb: (message: string, tone: "error" | "info" | "success", action?: { label: string; run: () => void }) => void) {
    this.onNotice = cb;
  }

  /**
   * Let React be told when the board needs a different tool.
   *
   * Only used after adding an image so far: the thing you want to do with a
   * picture you just dropped is move or resize it, and being left holding the
   * circle tool means a stray click draws on top of it instead.
   */
  setOnToolChange(cb: (tool: Tool) => void) {
    this.onToolChange = cb;
  }

  /** Let React act once the saved shapes are here: called after every load, and at once if one has already ended. */
  setOnLoaded(cb: () => void) {
    this.onLoaded = cb;
    if (this.everLoaded) cb();
  }

  /** Let React show an "Undo AI" control while there is a generation to undo. */
  setOnGenerationsChange(cb: (count: number) => void) {
    this.onGenerationsChange = cb;
    cb(this.generations.length);
  }

  private setGenerations(next: Generation[]) {
    this.generations = next;
    this.onGenerationsChange?.(next.length);
  }

  /** Let React follow how many shapes are selected - the AI panel tidies two or more. */
  setOnSelectionChange(cb: (count: number) => void) {
    this.selectedIds.onChange = cb;
    cb(this.selectedIds.size);
  }

  /**
   * Put an AI generation on the board where the user is looking, moved aside
   * if it would cover something already there, and bring all of it into view
   * clear of `covered` (screen areas under the toolbar and the AI panel),
   * zooming out if it is bigger than that. Returns how many shapes went down,
   * and the id the AI panel's Undo takes back.
   *
   * Every shape goes through commitShape like a drawn one - broadcast first,
   * then stored - carrying the ticket so the server credits it to ChalkLine AI.
   * The ids came with the ticket, so they are kept; only the position moves.
   */
  applyGeneration(
    { generationId, ticket, shapes, anchored }: GenerationResult,
    covered: Area[] = [],
    anchor?: { id: string; x: number; y: number }
  ): { count: number; undoId: string | null } {
    const box = boundsUnion(shapes);
    if (!box) return { count: 0, undoId: null };
    const size = { width: box.right - box.left, height: box.bottom - box.top };
    const free = freeArea(this.screenSize(), covered);
    const middle = { x: (free.left + free.right) / 2, y: (free.top + free.bottom) / 2 };
    let dx: number;
    let dy: number;
    if (anchored) {
      // beside what it's about, which may have moved while the AI worked: by as much as it did
      const now = anchor && this.existingShapes.find((s) => s.id === anchor.id);
      const at = now ? boundsOf(now) : null;
      [dx, dy] = at && anchor ? [at.left - anchor.x, at.top - anchor.y] : [0, 0];
    } else {
      const spot = clearSpot(size, toWorld(middle, this.camera), this.existingShapes.map(boundsOf));
      dx = spot.x - (box.left + box.right) / 2;
      dy = spot.y - (box.top + box.bottom) / 2;
    }
    const placed = shapes.filter((shape) => !this.shapeIds.has(shape.id));
    if (placed.length === 0) return { count: 0, undoId: null };
    for (const shape of placed) this.commitShape(translate(shape, dx, dy), ticket);
    this.setGenerations([...this.generations, { id: generationId, shapeIds: placed.map((s) => s.id) }]);

    this.bringIntoView({ left: box.left + dx, top: box.top + dy, right: box.right + dx, bottom: box.bottom + dy }, free);
    return { count: placed.length, undoId: generationId };
  }

  /** Moves the camera so `box` (on the board) shows inside `free` (on screen), unless it already does. */
  private bringIntoView(box: Area, free: Area) {
    const topLeft = toScreen({ x: box.left, y: box.top }, this.camera);
    const bottomRight = toScreen({ x: box.right, y: box.bottom }, this.camera);
    if (topLeft.x >= free.left && topLeft.y >= free.top && bottomRight.x <= free.right && bottomRight.y <= free.bottom) return;
    const fit = cameraFitting(box, { width: free.right - free.left, height: free.bottom - free.top });
    // zoomed out when it does not fit, never in: the user chose how close they are working
    const zoom = Math.min(this.camera.zoom, fit?.zoom ?? this.camera.zoom);
    const middle = { x: (free.left + free.right) / 2, y: (free.top + free.bottom) / 2 };
    this.setCamera({ zoom, scrollX: middle.x / zoom - (box.left + box.right) / 2, scrollY: middle.y / zoom - (box.top + box.bottom) / 2 });
  }

  /** The selection as Tidy sends it: ids to apply the answer to, and each shape's type and box for the model. */
  tidyTarget(): { ids: string[]; boxes: TidyBox[] } {
    const shapes = this.selectedShapes();
    return {
      ids: shapes.map((s) => s.id),
      boxes: shapes.map((s) => {
        const b = boundsOf(s);
        const round = Math.round;
        return { type: s.type, x: round(b.left), y: round(b.top), width: round(b.right - b.left), height: round(b.bottom - b.top) };
      }),
    };
  }

  /**
   * Apply Tidy's operations to the shapes that were selected when it was
   * asked, for everyone, as one update. Returns how many shapes moved, and
   * the id the AI panel's Undo takes back.
   */
  applyTidy(ops: TidyOp[], ids: string[]): { count: number; undoId: string | null } {
    const wanted = new Set(ids);
    const before = this.existingShapes.filter((s) => wanted.has(s.id));
    const changes = tidy(before.map((s) => ({ box: boundsOf(s), resize: resizeOf(s) })), ops);
    const moved: Shape[] = [];
    const after: Shape[] = [];
    before.forEach((shape, i) => {
      const c = changes[i]!;
      if (isIdentity(c)) return;
      const b = boundsOf(shape);
      const sized = c.sx === 1 && c.sy === 1 ? shape : scale(shape, { x: b.left, y: b.top }, c.sx, c.sy);
      moved.push(shape);
      after.push(translate(sized, c.dx, c.dy));
    });
    if (after.length === 0) return { count: 0, undoId: null };
    // their arrows go with them, in the same update, and come back with them on Undo
    const trailing = follow(followersOf(this.existingShapes, new Set(after.map((s) => s.id)), boundsOf), after, boundsOf);
    const trailed = new Set(trailing.map((s) => s.id));
    const undo = [...moved, ...this.existingShapes.filter((s) => trailed.has(s.id))];
    const undoId = newId();
    this.updateShapes([...after, ...trailing]);
    this.setGenerations([...this.generations, { id: undoId, before: undo }]);
    return { count: after.length, undoId };
  }

  /**
   * The words Fix spelling and Translate work on: box and circle labels and
   * text shapes, the selection's or else the board's, in board order, as
   * many as fit WORDS_ITEMS and WORDS_CHARS. `total` counts them all.
   */
  wordsTarget(): { items: { id: string; text: string }[]; total: number } {
    const all = (this.hasSelection() ? this.selectedShapes() : this.existingShapes).flatMap((s) => {
      const text = wordsOf(s);
      return text?.trim() ? [{ id: s.id, text }] : [];
    });
    const items: { id: string; text: string }[] = [];
    let chars = 0;
    for (const item of all) {
      if (items.length === WORDS_ITEMS || chars + item.text.length > WORDS_CHARS) break;
      chars += item.text.length;
      items.push(item);
    }
    return { items, total: all.length };
  }

  /**
   * Put Fix spelling's or Translate's words on the shapes they came back for,
   * for everyone, as one update. A shape that's gone, or whose words changed
   * since `sent`, is left alone. A box or circle grows to fit longer words,
   * its arrows following. Returns how many changed, and the id the AI
   * panel's Undo takes back.
   */
  applyWords(changes: { id: string; text: string }[], sent: Map<string, string>): { count: number; undoId: string | null } {
    const wanted = new Map(changes.map((c) => [c.id, c.text]));
    const measure = (text: string) => this.renderer.measure(text, DEFAULT_FONT_SIZE, DEFAULT_FONT_FAMILY);
    const before: Shape[] = [];
    const after: Shape[] = [];
    for (const shape of this.existingShapes) {
      const text = wanted.get(shape.id);
      if (text === undefined || wordsOf(shape) !== sent.get(shape.id)) continue;
      before.push(shape);
      after.push(withWords(shape, text, measure, DEFAULT_FONT_SIZE * LINE_HEIGHT));
    }
    if (after.length === 0) return { count: 0, undoId: null };
    // arrows on a box that grew follow it; words of theirs that changed keep their new text as they move
    const resized = (a: Shape, b: Shape) => (["left", "top", "right", "bottom"] as const).some((side) => boundsOf(a)[side] !== boundsOf(b)[side]);
    const grown = new Set(after.filter((s, i) => s.type !== "text" && resized(s, before[i]!)).map((s) => s.id));
    const changed = new Map(after.map((s) => [s.id, s]));
    const trailing = grown.size
      ? follow(followersOf(this.existingShapes, grown, boundsOf), after, boundsOf).map((s) => {
          const own = changed.get(s.id);
          return own?.type === "text" && s.type === "text" ? { ...s, text: own.text } : s;
        })
      : [];
    const trailed = new Set(trailing.map((s) => s.id));
    const undo = this.existingShapes.filter((s) => changed.has(s.id) || trailed.has(s.id));
    const undoId = newId();
    this.updateShapes([...after.filter((s) => !trailed.has(s.id)), ...trailing]);
    this.setGenerations([...this.generations, { id: undoId, before: undo }]);
    return { count: after.length, undoId };
  }

  /** Whether the selection holds handwriting: any pencil stroke. */
  hasHandwriting(): boolean {
    return this.selectedShapes().some((s) => s.type === "pencil");
  }

  /** The selected pencil strokes as notes, in reading order, for Handwriting to text. */
  handwritingNotes(): Note[] {
    return notesOf(this.selectedShapes(), boundsOf);
  }

  /**
   * Put the text read from handwriting where its notes were and take those
   * notes' strokes off the board, for everyone. `read[i]` says which of
   * `notes` shape i was read from. A note whose strokes changed or went while
   * the model was reading is left alone: shapes are never changed in place,
   * so the same objects still on the board means untouched. Returns how many
   * notes became text, and the id the AI panel's Undo takes back.
   */
  applyHandwriting({ generationId, ticket, shapes, read }: GenerationResult & { read: number[] }, notes: Note[]): { count: number; undoId: string | null } {
    const onBoard = new Set(this.existingShapes);
    const texts: Shape[] = [];
    const strokes: Shape[] = [];
    shapes.forEach((shape, i) => {
      const note = notes[read[i]!];
      if (!note || this.shapeIds.has(shape.id) || !note.strokes.every((s) => onBoard.has(s))) return;
      texts.push(shape);
      strokes.push(...note.strokes);
    });
    if (texts.length === 0) return { count: 0, undoId: null };
    for (const text of texts) this.commitShape(text, ticket);
    this.deleteShapes(strokes.map((s) => s.id));
    this.setGenerations([...this.generations, { id: generationId, shapeIds: texts.map((s) => s.id), removed: strokes }]);
    return { count: texts.length, undoId: generationId };
  }

  /** Tell the room this tab is (or stopped) waiting on the AI. */
  setAiBusy(busy: boolean) {
    this.connection.send({ type: "ai_status", roomId: this.roomId, busy });
  }

  /**
   * Take back the newest AI action, for everyone in the room: delete what it
   * drew, put back what it moved, and bring back what it took off. False when
   * it has to wait: strokes go back as a message and a write each, and the
   * socket server queues only so many writes a board.
   */
  undoLastGeneration(): boolean {
    const { stack, ids, restore, removed } = popLive(this.generations, (id) => this.shapeIds.has(id));
    if (removed.length > 0 && this.connection.unsent().length + removed.length > MAX_UNSAVED) {
      this.notify("Still saving earlier changes - try Undo again in a moment", "info");
      return false;
    }
    this.setGenerations(stack);
    this.deleteShapes(ids);
    this.updateShapes(restore);
    // under new ids: a deleted id is never reused, so a late resend of the delete can't take these away again
    for (const shape of removed) this.commitShape({ ...shape, id: newId() });
    return true;
  }

  /** Whether this action is the one an undo would take back: the newest with anything left on the board. */
  canUndoGeneration(id: string): boolean {
    return popLive(this.generations, (shapeId) => this.shapeIds.has(shapeId)).id === id;
  }

  /** The AI panel's Undo: only the action its message is about, and only while that is still the newest. */
  undoGeneration(id: string): boolean {
    return this.canUndoGeneration(id) && this.undoLastGeneration();
  }

  /** Let React follow the camera, for a zoom readout and a reset control. */
  setOnCameraChange(cb: (camera: Camera) => void) {
    this.onCameraChange = cb;
    cb(this.camera);
  }

  getCamera(): Camera {
    return this.camera;
  }

  setOnGridChange(cb: (on: boolean) => void) {
    this.onGridChange = cb;
    cb(this.showGrid);
  }

  toggleGrid() {
    this.showGrid = !this.showGrid;
    this.onGridChange?.(this.showGrid);
    this.requestPaint();
  }

  setOnContentVisibilityChange(cb: (visible: boolean) => void) {
    this.onContentVisibilityChange = cb;
    cb(this.contentVisible);
  }

  /**
   * Whether any shape overlaps what is on screen.
   *
   * "Overlaps", not "is contained": a shape larger than the viewport, or one
   * poking in at the edge, counts as visible. Being strict here would offer
   * to rescue someone who can already see their work.
   *
   * An empty board counts as visible - there is nothing to be lost from.
   */
  private computeContentVisible(): boolean {
    if (this.existingShapes.length === 0) return true;
    const view = visibleWorldBounds(this.screenSize(), this.camera);
    return shapesInBounds(this.existingShapes, view).length > 0;
  }

  /** Tell React, but only when the answer actually changed. */
  private notifyContentVisibility() {
    const visible = this.computeContentVisible();
    if (visible === this.contentVisible) return;
    this.contentVisible = visible;
    this.onContentVisibilityChange?.(visible);
  }

  /**
   * Scroll back to the nearest piece of work, without changing the zoom.
   *
   * Nearest rather than all of it: on a big board the thing you wandered off
   * from is the thing you want back, and framing everything would throw away
   * the magnification you were working at.
   *
   * Distance is measured to the shape's box rather than its centre, so a
   * long line running past the viewport counts as close - its centre could
   * be a long way off while the line itself is just out of frame.
   */
  scrollToNearestContent() {
    if (this.existingShapes.length === 0) return;
    const { width, height } = this.screenSize();
    const centre = toWorld({ x: width / 2, y: height / 2 }, this.camera);

    let best: Shape | null = null;
    let bestDistance = Infinity;
    for (const shape of this.existingShapes) {
      const b = boundsOf(shape);
      // distance from a point to a rectangle: zero inside it, otherwise the
      // gap on each axis independently
      const dx = Math.max(b.left - centre.x, 0, centre.x - b.right);
      const dy = Math.max(b.top - centre.y, 0, centre.y - b.bottom);
      const distance = Math.hypot(dx, dy);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = shape;
      }
    }
    if (!best) return;

    const b = boundsOf(best);
    this.setCamera(
      cameraCentredOn(
        { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 },
        { width, height },
        this.camera.zoom
      )
    );
  }

  /**
   * Move the camera and repaint.
   *
   * The single place the camera changes, so there is one place that remembers
   * to tell React and one place that remembers to repaint - neither of which
   * is obvious at the call sites.
   */
  private setCamera(next: Camera) {
    if (
      next.scrollX === this.camera.scrollX &&
      next.scrollY === this.camera.scrollY &&
      next.zoom === this.camera.zoom
    ) {
      return;
    }
    this.camera = next;
    this.onCameraChange?.(next);
    this.requestPaint();
  }

  /** Back to looking at the origin at actual size. */
  resetView() {
    this.setCamera(IDENTITY_CAMERA);
  }

  /**
   * Move the camera so the whole board is on screen.
   *
   * The answer to being lost on an infinite canvas, and more useful than
   * resetting the view: the origin is only where the work is if nobody has
   * scrolled, whereas this finds the work wherever it ended up.
   *
   * A shape being edited is included. It exists and has a position - leaving
   * it out could fit a board that does not contain all of it.
   */
  zoomToFit() {
    const bounds = boundsUnion(this.existingShapes);
    if (!bounds) {
      // nothing drawn: there is no "everything" to frame, and snapping to the
      // origin would look like the button had misfired
      this.notify("Nothing to fit yet", "info");
      return;
    }
    const next = cameraFitting(bounds, this.screenSize());
    if (next) this.setCamera(next);
  }

  /**
   * Zoom a step in or out, centred on the viewport.
   *
   * For buttons and keyboard shortcuts, where there is no cursor to anchor
   * on. Multiplicative, like the wheel: adding a constant feels fast when
   * zoomed out and glacial when zoomed in.
   */
  zoomBy(factor: number) {
    const { width, height } = this.screenSize();
    const centre = { x: width / 2, y: height / 2 };
    this.setCamera(zoomAt(this.camera, centre, this.camera.zoom * factor));
  }

  /** report something to the person, and keep it in the console for debugging */
  private notify(message: string, tone: "error" | "info" | "success" = "error") {
    if (tone === "error") console.error("[canvas]", message);
    this.onNotice?.(message, tone);
  }

  /** Takes a palette name ("ink", "red"), never a hex value. */
  setColor(color: string) {
    this.currentColor = color;
  }

  setTheme(theme: ThemeName) {
    // React effects re-run more often than the theme actually changes, and a
    // full repaint per re-render would be wasteful
    if (this.theme === theme) return;
    this.theme = theme;
    this.repaint();
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Painting
   * ══════════════════════════════════════════════════════════════════════ */

  /**
   * Fetch and decode the bytes for a hash, once.
   *
   * Marked "loading" before the request so a second frame does not start a
   * second fetch - at 60fps a drag over an unloaded image would otherwise
   * launch dozens.
   */
  /**
   * Resolve once this hash is decoded, or known to be unavailable.
   *
   * Never rejects: a picture that cannot be fetched is a fact about the
   * board, not a failure of whatever asked. Callers find out by looking at
   * the cache, the same way the painter does.
   */
  private ensureImage(hash: string): Promise<void> {
    const inFlight = this.imageLoads.get(hash);
    if (inFlight) return inFlight;

    const cached = this.images.get(hash);
    if (cached instanceof ImageBitmap || cached === "failed") {
      return Promise.resolve();
    }

    const load = this.loadImage(hash).finally(() => {
      this.imageLoads.delete(hash);
    });
    this.imageLoads.set(hash, load);
    return load;
  }

  private async loadImage(hash: string) {
    this.images.set(hash, "loading");
    try {
      const response = await fetch(imageUrl(hash));
      if (!response.ok) throw new Error(`storage returned ${response.status}`);
      const bitmap = await createImageBitmap(await response.blob());
      this.images.set(hash, bitmap);
      this.requestPaint();
    } catch (err) {
      console.error("[canvas] could not load image", hash, err);
      this.images.set(hash, "failed");
      this.requestPaint();
    }
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Export
   * ══════════════════════════════════════════════════════════════════════ */

  /** Whether anything is selected, so a caller can choose what to export. */
  hasSelection(): boolean {
    return this.selectedIds.size > 0;
  }

  /**
   * The selected shapes, in z-order.
   *
   * Filtered out of the shape list rather than collected from the id set, so
   * the result keeps list order - which is paint order. Reading the ids
   * instead would return them in selection order, and a group exported that
   * way would have its overlaps the wrong way round.
   */
  selectedShapes(): Shape[] {
    return this.existingShapes.filter((shape) => this.selectedIds.has(shape.id));
  }

  /** The one image selected, where it is, what else is near it and its picture, for Annotate…; null when that isn't the selection or it can't load. */
  async annotateTarget(): Promise<{ id: string; box: { x: number; y: number; width: number; height: number }; taken: ReturnType<typeof takenNear>; bitmap: ImageBitmap } | null> {
    const image = this.selectedImage();
    if (!image) return null;
    await this.ensureImage(image.hash);
    const bitmap = this.images.get(image.hash);
    if (!(bitmap instanceof ImageBitmap)) return null;
    const b = boundsOf(image);
    const taken = takenNear(b, this.existingShapes.filter((s) => s.id !== image.id).map(boundsOf));
    return { id: image.id, box: { x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top }, taken, bitmap };
  }

  /** The image selected, when the selection is exactly one image. */
  selectedImage(): Extract<Shape, { type: "image" }> | null {
    if (this.selectedIds.size !== 1) return null;
    const [shape] = this.selectedShapes();
    return shape?.type === "image" ? shape : null;
  }

  /** The selection, or else the board, read as a diagram, for Mermaid and PlantUML. */
  exportDiagram(): Diagram {
    return diagramOf(this.hasSelection() ? this.selectedShapes() : this.existingShapes, boundsOf);
  }

  /** The whole board as the AI reads it, `focus` (the selection, unless told otherwise) marked as what a question is about. */
  boardDigest(focus: ReadonlySet<string> | null = this.selectedIds): BoardDigest {
    return digestOf(diagramOf(this.existingShapes, boundsOf), focus ?? undefined);
  }

  /** Keep a pad behind these shapes until told otherwise; an empty set clears it. Never exported. */
  setHighlighted(ids: ReadonlySet<string>) {
    this.highlighted = ids;
    this.requestPaint();
  }

  /**
   * Bring these shapes into view where they don't already show: the camera
   * moves to them, and zooms out only if they wouldn't fit. Never under a
   * press or a pinch, where the board would slide from under the pointer.
   */
  reveal(ids: ReadonlySet<string>) {
    if (this.activePointer !== null || this.touches.size > 0) return;
    const box = boundsUnion(this.existingShapes.filter((s) => ids.has(s.id)));
    if (box) this.bringIntoView(box, freeArea(this.screenSize(), []));
  }

  /** Frame these shapes, as zoomToFit frames the board. False, having said so, when none of them are on the board. */
  zoomToShapes(ids: ReadonlySet<string>): boolean {
    const bounds = boundsUnion(this.existingShapes.filter((s) => ids.has(s.id)));
    if (!bounds) {
      this.notify("Those shapes aren't on the board any more", "info");
      return false;
    }
    const next = cameraFitting(bounds, this.screenSize());
    if (next) this.setCamera(next);
    return true;
  }

  /** Every shape in paint order, to read and never to change; null until the board has loaded. */
  shapes(): readonly Shape[] | null {
    return this.everLoaded ? this.existingShapes : null;
  }

  /** How many shapes carry words: boxes and circles with a label, and text. Auto-title waits for a few. */
  wordyShapes(): number {
    return this.existingShapes.filter((s) => wordsOf(s)?.trim()).length;
  }

  /**
   * Render the board, or the selection, to a bitmap.
   *
   * Returns null when there is nothing to draw, having already said so - the
   * caller only has to handle the picture.
   *
   * The await in the middle is the point of the whole method. Painting is
   * synchronous and cannot wait for a fetch, so a board drawn in the same
   * frame it was asked for would export dashed placeholders wherever a
   * picture had not happened to load yet. Everything is pulled in first, and
   * only then is a frame drawn.
   */
  async renderExport(
    scope: ExportScope,
    requestedScale = 3
  ): Promise<BoardRender | null> {
    const shapes = scope === "selection" ? this.selectedShapes() : this.existingShapes;

    if (shapes.length === 0) {
      this.notify(
        scope === "selection" ? "Nothing selected to export" : "Nothing to export yet",
        "info"
      );
      return null;
    }

    const hashes = new Set<string>();
    for (const shape of shapes) {
      if (shape.type === "image") hashes.add(shape.hash);
    }
    await Promise.all([...hashes].map((hash) => this.ensureImage(hash)));

    const render = await renderShapesToBlob(shapes, this.images, requestedScale);
    if (!render) {
      this.notify("That board is too large to export");
      return null;
    }

    // said here rather than swallowed: a quietly softer file is the kind of
    // thing someone discovers after printing it
    if (render.scale < render.requestedScale - 0.01) {
      this.notify(
        `Exported at ${render.scale.toFixed(1)}x - the board is too large for ${render.requestedScale}x`,
        "info"
      );
    }

    return render;
  }

  /**
   * A screen point - a drop position, a viewport centre - as a place on the
   * board. For React, which only ever has screen coordinates to offer.
   */
  screenToWorld(point: Point): Point {
    return toWorld(point, this.camera);
  }

  /**
   * A place on the board, as a position on screen.
   *
   * For positioning DOM over the canvas - the text editor, and anything else
   * that has to sit on top of a shape. The other edge of the same rule.
   */
  worldToScreen(point: Point): Point {
    return toScreen(point, this.camera);
  }

  /** Where the middle of the visible area is, on the board. */
  viewportCentreWorld(): Point {
    const { width, height } = this.screenSize();
    return toWorld({ x: width / 2, y: height / 2 }, this.camera);
  }

  /**
   * Put a file on the board: centred on `at` (a drop), or else (a paste or
   * the image button) by the middle of the view, beside anything already
   * there, and brought into view.
   *
   * Upload first, shape second: a shape pointing at bytes that failed to store
   * would draw a broken box for everyone, and it would be in the database.
   * Nothing is created until the hash is real.
   */
  async addImage(file: File, at?: Point) {
    const unsupported = unsupportedReason(file);
    if (unsupported) {
      this.notify(unsupported);
      return;
    }
    if (file.size === 0) {
      // a zero-byte file decodes to nothing, and the failure further down
      // would read as a corrupt image rather than an empty one
      this.notify(`${file.name || "That file"} is empty - there is nothing in it to upload.`);
      return;
    }
    try {
      const { hash, width, height } = await uploadImage(file);

      // Fit to a comfortable size on screen rather than the image's own,
      // which for a screenshot is usually larger than the viewport.
      //
      // a fraction of what is visible, in CSS pixels, converted to a world
      // size: zoomed out, the same fraction of the viewport is a much larger
      // piece of the board.
      const visible = this.screenSize();
      const maxOnScreen = Math.min(visible.width, visible.height) * 0.6;
      const maxInWorld = screenLengthToWorld(maxOnScreen, this.camera);
      const factor = Math.min(1, maxInWorld / Math.max(width, height));
      const w = Math.round(width * factor);
      const h = Math.round(height * factor);
      const centre = at ?? clearSpot({ width: w, height: h }, this.viewportCentreWorld(), this.existingShapes.map(boundsOf));

      const id = newId();
      this.commitShape({
        id,
        type: "image",
        // centre it on the drop point: dropping somewhere should put the image
        // under the cursor, not start it there
        x: centre.x - w / 2,
        y: centre.y - h / 2,
        width: w,
        height: h,
        hash,
        color: this.currentColor,
      });
      if (!at) this.bringIntoView({ left: centre.x - w / 2, top: centre.y - h / 2, right: centre.x + w / 2, bottom: centre.y + h / 2 }, freeArea(this.screenSize(), []));

      // Hand it over ready to be moved or resized. Nobody drops a picture in
      // order to keep drawing circles, and leaving the drawing tool active
      // means the first click lands a shape on top of it.
      //
      // Set here as well as asked of React: the state change arrives a render
      // later, and a mousedown in that gap would still be read as drawing.
      this.selectedTool = "select";
      this.selectedIds.clear();
      this.selectedIds.add(id);
      this.canvas.style.cursor = "default";
      this.onToolChange?.("select");
      this.requestPaint();
    } catch (err) {
      // Every step of the upload already knows why it failed; the only job
      // here is to not flatten that back into "something went wrong". The
      // original is still logged, because the sentence shown to the person is
      // deliberately not the stack trace a developer wants.
      console.error("[canvas] image upload failed:", err);
      this.notify(
        err instanceof UploadError
          ? err.message
          : "Could not upload that image. Try again in a moment."
      );
    }
  }

  /**
   * Paints immediately. Only for resize (setting canvas size wipes it, so
   * waiting a frame would flash) and theme changes. Otherwise use requestPaint().
   */
  repaint() {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.paint();
  }

  /** Schedules one paint on the next animation frame, however many times it's called. */
  private requestPaint() {
    if (this.frame !== null || this.destroyed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.paint();
    });
  }

  /**
   * Redraw the whole board: background, every saved shape in list order, then
   * other people's in-flight strokes, the selection, and the shape being
   * drawn on top.
   *
   * List order is z-order, and the load query sorts by creation time, so newer
   * shapes cover older ones.
   */
  private paint() {
    // device coordinates: the wipe has to cover the canvas itself, not a
    // scrolled and scaled rectangle that used to
    this.renderer.clear(THEMES[this.theme].canvas);

    // everything from here is in world coordinates
    this.renderer.beginWorld(
      this.camera.scrollX,
      this.camera.scrollY,
      this.camera.zoom,
      this.deviceRatio()
    );
    try {

    // first, so every shape sits on top of it
    if (this.showGrid) {
      this.renderer.grid(
        visibleWorldBounds(this.screenSize(), this.camera),
        gridSpacing(this.camera.zoom),
        THEMES[this.theme].grid,
        this.camera.zoom
      );
    }

    const now = performance.now();

    // Expire finished appear animations here, not while painting a shape:
    // off-screen shapes are skipped, so their entries would never expire and
    // the repaint loop below would run forever.
    for (const [id, appearedAt] of this.appearing) {
      if (now - appearedAt >= APPEAR_MS || !this.shapeIds.has(id)) this.appearing.delete(id);
    }

    // visible area plus margin, in world coordinates
    const view = visibleWorldBounds(this.screenSize(), this.camera);
    const margin = this.px(CULL_MARGIN);

    // the shapes themselves, through the one dispatch the exporter also
    // uses - everything above and below this call is chrome, which is
    // exactly what an export leaves out
    paintShapes(this.renderer, this.existingShapes, {
      // stored colours are palette names now, but old rows hold raw hex
      color: (stored) => this.paintColor(stored),
      images: this.images,
      placeholderColor: THEMES[this.theme].panelMuted,
      shade: THEMES[this.theme].shade,
      // the shape being edited is hidden while its overlay is open
      skipId: this.editingId,
      // skip off-screen shapes
      visible: {
        left: view.left - margin,
        top: view.top - margin,
        right: view.right + margin,
        bottom: view.bottom + margin,
      },
      onMissingImage: (hash) => void this.ensureImage(hash),
      // a pad behind anything that just appeared, fading over APPEAR_MS, and a steady one behind what's highlighted
      highlightAlpha: (shape) => {
        const steady = this.highlighted.has(shape.id) ? HIGHLIGHT_ALPHA : 0;
        const appearedAt = this.appearing.get(shape.id);
        if (appearedAt === undefined) return steady || null;
        const progress = (now - appearedAt) / APPEAR_MS;
        // ease out: bright immediately, then away quickly
        return Math.max(steady, 0.28 * (1 - progress) * (1 - progress));
      },
    });
    
    this.remoteStrokes.forEach((stroke) => {
      this.renderer.stroke(stroke.points, this.paintColor(stroke.color));
    });
    // the outline around the selected shape, over the shapes it frames but
    // under the eraser cursor
    if (this.selectedIds.size > 0) {
      // Drop selected ids whose shape is gone (erased, cleared, or deleted by
      // someone else).
      for (const id of [...this.selectedIds]) {
        if (!this.shapeIds.has(id)) this.forgetShape(id);
      }
      // single pass instead of one search per selected shape
      for (const shape of this.existingShapes) {
        if (!this.selectedIds.has(shape.id)) continue;
        const b = boundsOf(shape);
        this.renderer.selectionBox(
          b.left,
          b.top,
          b.right - b.left,
          b.bottom - b.top,
          THEMES[this.theme].accent,
          this.camera.zoom
        );
      }

      // one set of grips for the whole selection, around the union of the
      // outlines above - a group resizes as a single object
      const bounds = this.selectionBounds();
      if (bounds) {
        this.renderer.handles(handlesOf(bounds), THEMES[this.theme].accent, this.camera.zoom);
      }
    }

    // the rubber band, over the outlines it is about to replace
    if (this.marquee) {
      const { from, to } = this.marquee;
      this.renderer.marquee(
        from.x,
        from.y,
        to.x - from.x,
        to.y - from.y,
        THEMES[this.theme].accent,
        this.camera.zoom
      );
    }

    // the eraser's reach, on top of everything so it is never hidden
    if (this.selectedTool === "eraser" && this.cursor) {
      this.renderer.eraserCursor(
        this.cursor,
        this.px(ERASER_RADIUS),
        THEMES[this.theme].panelMuted,
        this.camera.zoom
      );
    }

    // in-progress shape, on top
    this.paintPreview();
    } finally {
      // in a finally because a throw mid-paint would otherwise leave the
      // transform set, and every later frame would compound on top of it
      this.renderer.endWorld();
    }

    // after the paint, so it reflects exactly what was just drawn - and here
    // rather than in setCamera, because shapes arriving or leaving can lose
    // the board just as easily as scrolling away from it
    this.notifyContentVisibility();

    // Keep painting while any shape is fading in; stops when the last expires.
    if (this.appearing.size > 0) this.requestPaint();
  }

  /**
   * Paints the shape being dragged out, using the same renderer calls and
   * elbow router as the committed shape. Called inside paint() with the
   * camera transform open.
   */
  private paintPreview() {
    if (!this.clicked || !this.pointer) return;
    const color = this.paintColor(this.currentColor);
    const from = this.start;
    const to = this.pointer;

    const rectKind = this.rectKind();
    if (this.selectedTool === "rect" || rectKind) {
      this.renderer.rect(from.x, from.y, to.x - from.x, to.y - from.y, color, THEMES[this.theme].shade, rectKind);
    } else if (this.selectedTool === "circle" || this.selectedTool === "sphere") {
      const { centerX, centerY, radius } = circleFromDrag(from, to);
      this.renderer.circle(centerX, centerY, radius, color, THEMES[this.theme].shade, this.circleKind());
    } else if (this.drawsStroke() && this.currentStrokeId) {
      this.renderer.stroke(this.currentStroke, color);
    } else if (this.selectedTool === "line") {
      this.renderer.polyline([from, to], color);
    } else {
      const points = this.arrowPoints(from, to);
      if (points) this.renderer.arrow(points, color);
    }
  }

  /** The outline the current tool draws in a rect's box; tool names match the kinds. */
  private rectKind(): RectKind | undefined {
    return (RECT_KINDS as readonly string[]).includes(this.selectedTool) ? (this.selectedTool as RectKind) : undefined;
  }

  private circleKind(): "sphere" | undefined {
    return this.selectedTool === "sphere" ? "sphere" : undefined;
  }

  /** Whether the current tool draws freehand: the pencil, and the smart pencil until it lets go. */
  private drawsStroke(): boolean {
    return this.selectedTool === "pencil" || this.selectedTool === "smartPencil";
  }

  /** Points for the current arrow tool, or null for any other tool; the preview and the saved shape share it. */
  private arrowPoints(from: Point, to: Point): Point[] | null {
    if (this.selectedTool === "arrow") return elbowPoints(from, to);
    if (this.selectedTool === "straightArrow") return straightPoints(from, to);
    if (this.selectedTool === "slantArrow") return [from, to];
    return null;
  }

  /**
   * What to actually stroke with, given a stored colour and the current theme.
   * The renderer never resolves colours itself - it is handed real values.
   */
  private paintColor(stored?: string) {
    return resolveColor(stored, this.theme);
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Loading
   * ══════════════════════════════════════════════════════════════════════ */

  /**
   * Fetches the saved board and replaces local state with it. Runs when the
   * room is joined (first time and after each reconnect) and on `resync`.
   *
   * Messages that arrive while the request is in flight wait in `backlog`
   * and are applied on top of the snapshot; applying them to the old list
   * and then overwriting it would drop new shapes and resurrect deleted
   * ones. Our own unconfirmed changes are re-applied on top too. The server
   * only sends "joined"/"resync" once earlier writes have landed, so nothing
   * falls between the snapshot and the backlog.
   */
  private async load() {
    const run = ++this.loadRun;
    if (this.loadRetry) clearTimeout(this.loadRetry);
    this.loadRetry = null;
    this.loading = true;

    let shapes: Shape[];
    try {
      shapes = await getExistingShapes(this.roomId);
    } catch (err) {
      if (run !== this.loadRun || this.destroyed) return;
      if (err instanceof BoardGoneError) {
        this.notify("This board no longer exists, or is no longer shared with you.");
        this.connection.close();
        return;
      }
      // e.g. expired token or sleeping backend: say so once, retry with backoff (max 15s)
      console.error("[canvas] could not load existing shapes:", err);
      if (this.loadFailures === 0) this.notify("Could not load this board. Retrying...");
      const delay = Math.min(15_000, 1000 * 2 ** this.loadFailures++);
      this.loadRetry = setTimeout(() => void this.load(), delay);
      return;
    }
    if (run !== this.loadRun || this.destroyed) return;
    this.loadFailures = 0;

    this.existingShapes = shapes;
    this.shapeIds = new Set(shapes.map((s) => s.id));
    this.remoteStrokes.clear();
    // revert snapshots are obsolete; the database just answered
    this.pendingUpdates.clear();

    for (const message of this.connection.unsent()) this.applyRemote(message);
    const backlog = this.backlog;
    this.backlog = [];
    this.loading = false;
    for (const message of backlog) this.applyRemote(message);

    if (this.connection.takeOverflow()) {
      this.notify("You were offline for too long to keep everything - some changes were not saved.");
    }
    this.requestPaint();
    // in sync with the server: send queued changes
    this.connection.flush();
    this.everLoaded = true;
    this.onLoaded?.();
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Messages in
   * ══════════════════════════════════════════════════════════════════════ */

  /**
   * Entry point for server messages about this board. While loading they are
   * held (see load()), except `resync` (which triggers a load) and `error`.
   */
  private receive(message: ServerMessage) {
    if (message.type === "resync") {
      void this.load();
      return;
    }
    if (this.loading && message.type !== "error") {
      if (this.backlog.length >= MAX_BACKLOG) {
        // far more than a load should need to hold; reload, as these are stored by now
        this.backlog = [];
        void this.load();
        return;
      }
      this.backlog.push(message);
      return;
    }
    this.applyRemote(message);
  }

  /**
   * Applies one change to the board: another user's change, the echo of our
   * own, or (after a reload) our own unsent changes re-applied. Every branch
   * is idempotent. A bad frame is caught so it can't end the session.
   */
  private applyRemote(message: ServerMessage | OutgoingMessage) {
    try {
      if (message.type === "shape") {
        const incoming = message.shape as { id?: string; type?: string; data?: object } | undefined;
        const id = (message.id ?? incoming?.id) as string | undefined;
        if (!incoming?.type || !incoming.data || !id) return;

        // ignore our own echo or a resend, to avoid duplicates
        if (!this.shapeIds.has(id)) {
          const shape = { ...incoming.data, id, type: incoming.type };
          // the server validates, but never let an undrawable shape into the
          // list, where it would throw on every frame
          if (!isDrawable(shape)) return;
          this.shapeIds.add(id);
          this.markAppearing(id);
          this.existingShapes.push(shape);
        }

        // the finished shape replaces its live preview
        if (message.strokeId) {
          this.remoteStrokes.delete(message.strokeId as string);
        }
        this.requestPaint();
      } else if (message.type === "stroke_start") {
        // someone started drawing: hold their points until the shape arrives
        if (this.remoteStrokes.size < 200) {
          this.remoteStrokes.set(message.strokeId as string, {
            color: typeof message.color === "string" ? message.color : DEFAULT_COLOR,
            points: [],
            seenAt: performance.now(),
          });
          this.scheduleStrokeSweep();
        }
      } else if (message.type === "stroke_points") {
        const stroke = this.remoteStrokes.get(message.strokeId as string);
        const points = message.points;
        // a stroke we never saw start (we joined mid-draw): nothing to extend
        if (stroke && Array.isArray(points) && stroke.points.length + points.length <= MAX_POINTS) {
          for (const p of points as Point[]) {
            if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) stroke.points.push({ x: p.x, y: p.y });
          }
          stroke.seenAt = performance.now();
          this.requestPaint();
        }
      }
      else if (message.type === "update_shape" || message.type === "update_shapes") {
        // one gesture: a single shape or a whole selection
        const updates = (
          message.type === "update_shape" ? [message.update] : message.updates
        ) as { id: string; data: Record<string, unknown> }[] | undefined;
        if (!Array.isArray(updates)) return;
        const byId = new Map(updates.filter(Boolean).map((u) => [u.id, u.data]));
        // Our own update, relayed back: the server has it, so there is
        // nothing left to revert. Ahead of the check below, so an
        // intermediate send added later is still acknowledged rather than
        // leaving a snapshot that outlives the drag.
        for (const id of byId.keys()) this.pendingUpdates.delete(id);

        let touched = false;
        for (let i = 0; i < this.existingShapes.length; i++) {
          const current = this.existingShapes[i]!;
          const data = byId.get(current.id);
          // Someone else moving a shape under our cursor: both sides would
          // be writing a position to the same entry many times a second,
          // and it would visibly oscillate between the two. Theirs is
          // dropped, so our release is the last write the server stores -
          // last writer wins, not a merge.
          if (!data || this.dragOriginals.has(current.id) || this.resizing?.originals.has(current.id)) {
            continue;
          }
          // whole, as the server stores it: merged, a label someone removed would stay on this screen
          const next = { ...data, id: current.id, type: current.type };
          // skip geometry that doesn't fit the shape's type
          if (!isDrawable(next)) continue;
          this.existingShapes[i] = next;
          touched = true;
        }
        if (touched) this.requestPaint();
      }
      else if (message.type === "delete_shape" || message.type === "delete_shapes") {
        const ids = (message.type === "delete_shape" ? [message.id] : message.ids) as string[] | undefined;
        if (!Array.isArray(ids) || ids.length === 0) return;
        const gone = new Set(ids);
        this.existingShapes = this.existingShapes.filter((sh) => !gone.has(sh.id));
        for (const id of ids) {
          this.shapeIds.delete(id);
          // clear stale selection now, for anything reading it before the next paint
          this.forgetShape(id);
        }
        this.requestPaint();
      }
      else if (message.type === "clear_room") {
        this.existingShapes = [];
        this.shapeIds.clear();
        this.remoteStrokes.clear();
        // empty board: nothing left to select, drag, revert or undo
        this.setGenerations([]);
        this.selectedIds.clear();
        this.dragOriginals.clear();
        this.marquee = null;
        this.resizing = null;
        this.pendingUpdates.clear();
        this.requestPaint();
      } else if (message.type === "error") {
        // Server refused something. Show it to the user, and if it names a
        // shape, undo our optimistic change.
        if (typeof message.id === "string") {
          const previous = this.pendingUpdates.get(message.id);
          if (previous) {
            this.pendingUpdates.delete(message.id);
            this.applyShape(previous);
          }
        }
        this.notify(typeof message.message === "string" ? message.message : "The server refused that action");
      }
    } catch (err) {
      console.error("[canvas] bad message from server:", err);
    }
  }

  /**
   * Drops live strokes that stopped receiving points (author disconnected
   * before finishing), which would otherwise stay until reload. The timer
   * only runs while strokes exist.
   */
  private scheduleStrokeSweep() {
    if (this.strokeSweep !== null) return;
    this.strokeSweep = setTimeout(() => {
      this.strokeSweep = null;
      const now = performance.now();
      for (const [id, stroke] of this.remoteStrokes) {
        if (now - stroke.seenAt > REMOTE_STROKE_TTL_MS) this.remoteStrokes.delete(id);
      }
      this.requestPaint();
      if (this.remoteStrokes.size > 0) this.scheduleStrokeSweep();
    }, REMOTE_STROKE_TTL_MS);
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Messages out
   * ══════════════════════════════════════════════════════════════════════ */

  /**
   * All outgoing messages go through here to the connection, which sends or
   * queues them, so nothing else cares whether the socket is up.
   */
  private send(payload: OutgoingMessage) {
    this.connection.send(payload);
  }

  /** Wipe the room for everyone. The server deletes the rows and broadcasts. */
  clearRoom() {
    this.send({
      type: "clear_room",
      roomId: this.roomId,
    });
  }

  /**
   * The one path a finished shape takes, whatever created it: remember it
   * locally so it appears instantly, then tell the server. The echo comes back
   * carrying the same id and is ignored, because the id is already in shapeIds.
   *
   * Shared by the mouse handlers and by text, which commits on a blur rather
   * than a mouseup.
   */
  private commitShape(unrounded: Shape, ticket?: string) {
    // the other place geometry leaves this client, so rounded for the same
    // reason as updateShape: a circle dragged out lands on x.5 as often as
    // not, and that fraction would be stored and broadcast forever
    const shape = roundShape(unrounded);
    this.existingShapes.push(shape);
    this.shapeIds.add(shape.id);
    this.markAppearing(shape.id);
    // paint it now rather than waiting for the server to echo it back: text
    // would otherwise disappear with its editor and reappear a round trip
    // later. Drag tools hide this because their preview already drew it.
    this.requestPaint();
    // id and type travel at the top level: they are identity, not geometry, so
    // they stay out of the JSON column that `data` becomes
    const { type, id, ...data } = shape;

    this.send({
      type: "shape",
      id,
      shape: {
        type,
        data,
      },
      strokeId: this.currentStrokeId, // included for pencil; ignored otherwise
      roomId: this.roomId,
      ...(ticket && { ticket }),
    });
  }
  /**
   * Replace a shape locally and repaint, without telling anyone.
   *
   * Used for the frames of a drag: at 60 moves a second, sending each one
   * would put a row write on the socket per frame. The move is broadcast once,
   * on release.
   *
   * Replaced in place rather than removed and pushed, because list order is
   * z-order - a moved shape must not jump in front of what was covering it.
   */
  private replaceShape(shape: Shape): boolean {
    const index = this.existingShapes.findIndex((s) => s.id === shape.id)
    if(index === -1) {
      return false;
    }
    this.existingShapes[index] = shape;
    return true;
  }

  private applyShape(shape: Shape): boolean {
    const replaced = this.replaceShape(shape);
    if (replaced) this.requestPaint();
    return replaced;
  }

  /**
   * The same, for a whole selection: one repaint at the end rather than one
   * per shape, so dragging twenty shapes costs the same frame as dragging one.
   *
   * One pass over the board; searching per shape made group drags
   * O(selection x board).
   */
  private applyShapes(shapes: Shape[]) {
    const byId = new Map(shapes.map((shape) => [shape.id, shape]));
    let any = false;
    for (let i = 0; i < this.existingShapes.length; i++) {
      const next = byId.get(this.existingShapes[i]!.id);
      if (next) {
        this.existingShapes[i] = next;
        any = true;
      }
    }
    if (any) this.requestPaint();
  }

  /** Replace a shape everywhere: locally, for everyone else, and in the database. */
   updateShape(unrounded: Shape) {
    // the one place geometry leaves this client, so the one place worth
    // tidying: a drag's intermediate frames stay fractional and smooth, and
    // only the committed result is rounded
    const shape = roundShape(unrounded);
    const previous = this.existingShapes.find((s) => s.id === shape.id);
    if (!this.applyShape(shape)) {
      return;
    }
    // keep the first version from before this burst of updates: two edits in a
    // row should revert to how the shape looked before either of them
    if (previous && !this.pendingUpdates.has(shape.id)) {
      this.pendingUpdates.set(shape.id, previous);
    }
    // type travels with the geometry so the server can validate one against the other
    const { type, id, ...data } = shape;
    this.send({
      type: "update_shape",
      roomId: this.roomId,
      update: { id, shapeType: type, data },
    })
  }
  /**
   * Replace many shapes at once: locally, for everyone else, and in the
   * database - in one message.
   *
   * A group gesture touches every shape in the selection, and sending one
   * update per shape made the cost scale with the selection: fifty shapes was
   * fifty messages and fifty round trips to Postgres, which measured at sixty
   * seconds and did not all finish. The work is the same; it is the round
   * trips that scale, so the gesture travels as one message and lands as one
   * statement.
   */
  updateShapes(unrounded: Shape[]) {
    const wanted = new Map(unrounded.map((shape) => [shape.id, roundShape(shape)]));
    const applied: Shape[] = [];

    for (let i = 0; i < this.existingShapes.length; i++) {
      const current = this.existingShapes[i]!;
      const next = wanted.get(current.id);
      if (!next) continue;
      // the version from before this burst, so a refusal can be undone
      if (!this.pendingUpdates.has(current.id)) this.pendingUpdates.set(current.id, current);
      this.existingShapes[i] = next;
      applied.push(next);
    }
    if (applied.length === 0) return;

    // one repaint for the whole set, not one per shape
    this.requestPaint();

    // one message per gesture, split only if it would exceed the server's limit
    let batch: { id: string; shapeType: string; data: object }[] = [];
    let size = 0;
    const sendBatch = () => {
      if (batch.length > 0) this.send({ type: "update_shapes", roomId: this.roomId, updates: batch });
      batch = [];
      size = 0;
    };
    for (const { type, id, ...data } of applied) {
      const update = { id, shapeType: type, data };
      const length = JSON.stringify(update).length;
      if (batch.length >= MAX_BATCH || size + length > MAX_BATCH_CHARS) sendBatch();
      batch.push(update);
      size += length;
    }
    sendBatch();
  }

  /** Deletes many shapes in one message (split past the batch cap). */
  deleteShapes(ids: string[]) {
    const gone = new Set(ids.filter((id) => this.shapeIds.has(id)));
    if (gone.size === 0) return;

    this.existingShapes = this.existingShapes.filter((shape) => !gone.has(shape.id));
    for (const id of gone) {
      this.shapeIds.delete(id);
      this.forgetShape(id);
    }
    this.requestPaint();

    const removed = [...gone];
    for (let i = 0; i < removed.length; i += MAX_BATCH) {
      this.send({ type: "delete_shapes", ids: removed.slice(i, i + MAX_BATCH), roomId: this.roomId });
    }
  }

  /**
   * Drop every reference to a shape that no longer exists.
   *
   * A selected id would outline nothing, a drag original would be translated
   * into a shape that is not in the list, and a pending snapshot would be a
   * revert target for something already gone.
   */
  private forgetShape(id: string) {
    this.selectedIds.delete(id);
    this.dragOriginals.delete(id);
    // a resize of a selection one of whose shapes has gone would scale from a
    // box that no longer describes it
    if (this.resizing?.originals.has(id)) this.resizing = null;
    this.pendingUpdates.delete(id);
  }

  /**
   * Whether a point lands inside the box of something already selected.
   *
   * Open paths - an arrow, a line, a pencil stroke - have no interior, so
   * hitTestInside cannot help them and they can only be grabbed within a few
   * pixels of the stroke itself. An elbow arrow is mostly empty space inside
   * its own bounding box, which made it feel ungrabbable. Once a shape is
   * selected, its whole box becomes a handle, which is what every other
   * editor does.
   */
  private pointInSelection(point: Point): boolean {
    const slack = this.px(SELECT_TOLERANCE);
    for (const shape of this.existingShapes) {
      if (!this.selectedIds.has(shape.id)) continue;
      const b = boundsOf(shape);
      if (
        point.x >= b.left - slack &&
        point.x <= b.right + slack &&
        point.y >= b.top - slack &&
        point.y <= b.bottom + slack
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * The box around everything selected, or null when nothing is.
   *
   * One box for the whole selection, so twenty shapes resize as one object
   * rather than each about its own corner.
   */
  private selectionBounds(): Bounds | null {
    if (this.selectedIds.size === 0) return null;
    return boundsUnion(this.existingShapes.filter((s) => this.selectedIds.has(s.id)));
  }

  /**
   * The corner of the grip under a point, or null.
   *
   * Reads the selection's box, so it answers for a group exactly as it does
   * for one shape.
   */
  private hoveredHandle(point: Point): Corner | null {
    const bounds = this.selectionBounds();
    if (!bounds) return null;
    return handleAt(bounds, point, this.px(HANDLE_GRAB))?.corner ?? null;
  }

  /** Snapshot every selected shape, so a drag can be computed from originals. */
  private beginDrag() {
    this.dragOriginals.clear();
    for (const shape of this.existingShapes) {
      if (this.selectedIds.has(shape.id)) {
        // deep: the three point-based types would otherwise share their
        // points array with the shape still on the board
        this.dragOriginals.set(shape.id, structuredClone(shape));
      }
    }
    this.followers = followersOf(this.existingShapes, new Set(this.dragOriginals.keys()), boundsOf);
  }

   deleteShape(id: string) {
    const index = this.existingShapes.findIndex((s) => s.id === id)
    if(index ===-1) {
      return;
    }
    this.existingShapes.splice(index, 1);
    this.shapeIds.delete(id)
    // covers the eraser and an emptied text box too, not just the Delete key
    this.forgetShape(id);
    this.requestPaint();
    this.send({
      type:"delete_shape", 
      id,
      roomId: this.roomId,
    }) 
  }
  /**
   * Create a text shape. Called by the editor overlay once someone finishes
   * typing - the position came from the click that opened it.
   *
   * Colour is the palette name, like every other shape; the overlay shows a
   * resolved value while typing, but what is stored is the name.
   */
  addText(at: Point, text: string, fontSize: number, fontFamily: string) {
    this.commitShape({
      id: newId(),
      type: "text",
      x: at.x,
      y: at.y,
      text,
      fontSize,
      fontFamily,
      color: this.currentColor,
    });
  }
  editText(id:string, text:string) {
    const shape = this.existingShapes.find((s) => s.id === id); 
    if(!shape || shape.type!== "text") return
    this.editingId = null;
    if(text.trim() === "") return this.deleteShape(id);
    this.updateShape({...shape, text})
  }
  endTextEdit() {
    this.editingId = null;
    this.requestPaint();
  }

  /**
   * Open the editor on a box's or circle's words: a double click with any tool
   * but the text tool and the eraser, or Enter with that one shape selected.
   * The text tool keeps making free text, so a note can still go inside a box.
   */
  private editLabelOf(box: Labelled) {
    const lineHeight = DEFAULT_FONT_SIZE * LINE_HEIGHT;
    const area = labelArea(box, 1, lineHeight);
    this.editingId = box.id;
    this.requestPaint(); // its words hide while the editor shows them
    // wrapped where paint wraps them: a shape too small for a line still gets a few characters
    this.onTextRequest?.({ at: { x: area.cx, y: area.cy }, box, width: Math.max(area.width, minLabelWidth(lineHeight)) });
  }

  /** Save a box's or circle's words; empty removes them. */
  editLabel(id: string, text: string) {
    this.editingId = null;
    const shape = this.existingShapes.find((s) => s.id === id);
    const label = text.trim();
    if (!shape || (shape.type !== "rect" && shape.type !== "circle") || (shape.label ?? "") === label) {
      this.requestPaint();
      return;
    }
    const next: Labelled = { ...shape };
    if (label) next.label = label;
    else delete next.label;
    this.updateShape(next);
  }

  /**
   * Wheel: scroll to pan, ctrl/cmd-wheel to zoom.
   *
   * The ctrlKey convention is not ours - a trackpad pinch is delivered by
   * every browser as a wheel event with ctrlKey set, even when no key is
   * held. Honouring it is how pinch-to-zoom works without touch handling.
   *
   * preventDefault throughout, or the browser pans the page and the pinch
   * zooms the whole document instead of the board. passive: false is what
   * makes that possible at all.
   */
  wheelHandler = (e: WheelEvent) => {
    e.preventDefault();

    if (e.ctrlKey || e.metaKey) {
      // deltaY ranges from fractions on a trackpad to 100+ on a mouse, and
      // deltaMode varies again in Firefox. Clamp rather than trust it, so one
      // violent scroll cannot jump the whole zoom range in a frame.
      const step = Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) / 200);
      this.setCamera(zoomAt(this.camera, this.screenPointOf(e), this.camera.zoom * step));
      return;
    }

    // Plain scroll pans. The deltas are screen pixels, so they are divided by
    // zoom to become the world distance the board should move - a flick of
    // the wheel should cover the same amount of screen at any zoom.
    this.setCamera({
      ...this.camera,
      scrollX: this.camera.scrollX - e.deltaX / this.camera.zoom,
      scrollY: this.camera.scrollY - e.deltaY / this.camera.zoom,
    });
  };

  /**
   * Space is held, so the next drag pans instead of drawing.
   *
   * Checked in mousedown rather than switching tools, so the tool the person
   * chose is still there when they let go.
   */
  private spaceKeyHandler = (e: KeyboardEvent) => {
    if (e.code !== "Space") return;
    if (isTypingTarget(document.activeElement)) return;
    const held = e.type === "keydown";
    if (held === this.spaceHeld) return;
    this.spaceHeld = held;
    // space also scrolls the page; while it is a pan modifier it must not
    e.preventDefault();
    this.canvas.style.cursor = held ? "grab" : this.cursorForTool();
  };

  /** The resting cursor for the active tool, with no gesture in progress. */
  /**
   * A constant measured in screen pixels, as a world distance right now.
   *
   * Hit tolerances, grip sizes and the "too small to be deliberate" floor are
   * judged by eye and hand, so they are screen measures - but every
   * comparison they take part in now happens in world space. Without this
   * they would grow and shrink with the board: unhittable zoomed in,
   * swallowing everything zoomed out.
   */
  /**
   * Physical pixels per CSS pixel, as the canvas is actually set up.
   *
   * Measured from the element rather than read from window.devicePixelRatio,
   * so it cannot disagree with how React sized the backing store - and so it
   * follows the window being dragged to a display with a different density
   * without anything having to listen for that.
   */
  private deviceRatio(): number {
    const cssWidth = this.canvas.clientWidth;
    if (!cssWidth) return 1;
    return this.canvas.width / cssWidth;
  }

  /**
   * The visible area in CSS pixels.
   *
   * canvas.width is the backing store, which is dpr times larger. Anything
   * reasoning about what a person can see - where the middle of the screen
   * is, how big a pasted image should look - wants this, not that.
   */
  private screenSize(): { width: number; height: number } {
    const dpr = this.deviceRatio();
    return { width: this.canvas.width / dpr, height: this.canvas.height / dpr };
  }

  private px(screenPixels: number): number {
    return screenLengthToWorld(screenPixels, this.camera);
  }

  private cursorForTool(): string {
    if (this.selectedTool === "eraser") return "none";
    if (this.selectedTool === "hand") return "grab";
    if (this.selectedTool === "select") return "default";
    return "crosshair";
  }

  initMouseHandlers() {
    // pointer events: one set for mouse, pen and touch
    this.canvas.addEventListener("pointerdown", this.pointerDownHandler);
    this.canvas.addEventListener("mousedown", this.panGuard);
    // not passive: this handler calls preventDefault on every event, and a
    // passive listener is forbidden from doing so
    this.canvas.addEventListener("wheel", this.wheelHandler, { passive: false });
    window.addEventListener("keydown", this.spaceKeyHandler);
    window.addEventListener("keyup", this.spaceKeyHandler);
    // on window, not the canvas: a release outside the canvas must still end
    // the drag, or it would run on with no button held
    window.addEventListener("pointerup", this.pointerUpHandler);
    window.addEventListener("pointercancel", this.pointerUpHandler);
    this.canvas.addEventListener("pointermove", this.pointerMoveHandler);
    this.canvas.addEventListener("dblclick", this.dblClickHandler);
    window.addEventListener("keydown", this.keyboardHandler)
    // text in the web font paints as its fallback until the font arrives;
    // ask for it now rather than on the first handwritten note
    document.fonts.addEventListener("loadingdone", this.fontsLoaded);
    void document.fonts.load('20px "ChalkLine Hand"').catch(() => {});
  }

  /** A font arrived: text boxes were measured with its fallback, so measure and paint again. */
  private fontsLoaded = () => {
    forgetMeasuredBounds();
    this.requestPaint();
  };

  /** where the cursor is now */
  private pointOf(e: MouseEvent): Point {
    return toWorld(this.screenPointOf(e), this.camera);
  }

  /**
   * Where the pointer is on the canvas, in screen pixels.
   *
   * clientX is relative to the viewport, not to the canvas. Those coincide
   * today only because the canvas sits at the origin - the moment anything
   * gains a margin or a toolbar takes space, every coordinate is silently
   * off by that much. getBoundingClientRect costs nothing here and removes
   * the assumption.
   *
   * Needed by panning, which is the one thing that wants a screen delta, and
   * by zooming, which anchors on the cursor's screen position.
   */
  private screenPointOf(e: MouseEvent): Point {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  /** where the current drag began */
  private dragStart(): Point {
    return this.start;
  }

  /**
   * Mark a shape as newly arrived, so the repaint draws a pad behind it that
   * fades away. Runs for shapes you drew and shapes other people drew - which
   * is the point: it is how you notice something appearing across the room.
   */
  private markAppearing(id: string) {
    this.appearing.set(id, performance.now());
    // paint() keeps repainting while anything is fading in
    this.requestPaint();
  }

  /** Sends points collected since the last send as one message. */
  private sendStrokePoints() {
    if (!this.currentStrokeId || this.strokeOutbox.length === 0) return;
    this.send({
      type: "stroke_points",
      strokeId: this.currentStrokeId,
      points: this.strokeOutbox.splice(0, MAX_STROKE_POINTS),
      roomId: this.roomId,
    });
  }

  /** Pencil up: stop sending and reset stroke state. */
  private endStroke() {
    if (this.strokeTimer) clearInterval(this.strokeTimer);
    this.strokeTimer = null;
    this.strokeOutbox = [];
    this.currentStroke = [];
    this.currentStrokeId = null;
  }

  /**
   * Erase the topmost shape under a point, if there is one.
   *
   * No record of what has already been erased is needed: deleteShape removes
   * the shape from existingShapes, so the next hit test cannot find it again.
   */
  private eraseAt(at: Point) {
    const hit = hitTest(this.existingShapes, at, this.px(ERASER_RADIUS));
    if (hit) this.deleteShape(hit.id);
  }

  /* ══════════════════════════════════════════════════════════════════════
   * Which pointer may act. One at a time drives the tool, through the three
   * handlers further down, which a mouse used to call directly. A second
   * finger drops what the first began, and the two pan and zoom. A pen drops
   * whatever a finger or the palm began, and takes over.
   * ════════════════════════════════════════════════════════════════════ */

  /** Whether the pointer in charge is a finger. */
  private fingerActive(): boolean {
    return this.activePointer !== null && this.touches.has(this.activePointer);
  }

  /** The first two fingers down, where they are on screen. */
  private fingers(): [Point, Point] | null {
    const [a, b] = this.touches.values();
    return a && b ? [a, b] : null;
  }

  /** A grab distance in screen pixels as a world distance: doubled for a finger, which is blunter than a cursor. */
  private grab(pixels: number): number {
    return this.px(this.lastDown?.pointerType === "touch" ? pixels * 2 : pixels);
  }

  pointerDownHandler = (e: PointerEvent) => {
    // the same pointer pressing again: its release never reached us
    if (e.pointerId === this.activePointer) this.cancelGesture();

    if (e.pointerType === "touch") {
      // a first finger means no other is down, so any still held here was lost
      if (e.isPrimary && this.touches.size > 0) {
        if (this.fingerActive()) this.cancelGesture();
        this.touches.clear();
        this.pinching = false;
      }
      // a pen or a mouse is at work: fingers, and a resting palm, do nothing
      if (this.activePointer !== null && !this.fingerActive()) return;
      this.touches.set(e.pointerId, this.screenPointOf(e));
      if (this.touches.size > 1) {
        if (!this.pinching) this.cancelGesture();
        this.pinching = true;
        return;
      }
    } else {
      // a pen outranks whatever a finger or the palm began; a mouse waits its turn
      if (e.pointerType !== "pen" && this.activePointer !== null) return;
      this.cancelGesture();
      this.touches.clear();
      this.pinching = false;
    }

    this.activePointer = e.pointerId;
    this.lastDown = e;
    try {
      // so a drag that leaves the canvas keeps reporting
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // a scripted pointer has nothing to capture
    }
    // a finger may be the first of two, so its press waits until it moves or lifts
    this.waiting = e.pointerType === "touch";
    if (!this.waiting) this.mouseDownHandler(e);
  };

  pointerMoveHandler = (e: PointerEvent) => {
    if (this.touches.has(e.pointerId)) {
      const before = this.pinching ? this.fingers() : null;
      this.touches.set(e.pointerId, this.screenPointOf(e));
      if (this.pinching) {
        const after = this.fingers();
        if (before && after) this.setCamera(pinch(this.camera, before, after));
        return;
      }
    }
    if (this.activePointer === null) {
      // nobody is in charge: a mouse or pen hovering gets its hints, a leftover finger nothing
      if (e.pointerType !== "touch") this.mouseMoveHandler(e);
      return;
    }
    if (e.pointerId !== this.activePointer) return;
    if (this.waiting) {
      const [from, to] = [this.screenPointOf(this.lastDown!), this.screenPointOf(e)];
      if (Math.hypot(to.x - from.x, to.y - from.y) < TAP_SLOP) return;
      this.waiting = false;
      this.mouseDownHandler(this.lastDown!);
    }
    // a pen reports faster than the screen refreshes; a stroke takes every
    // point, or a quick curve comes out as corners
    const pieces = this.currentStrokeId && typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    if (pieces.length > 1) for (const piece of pieces) this.mouseMoveHandler(piece);
    else this.mouseMoveHandler(e);
  };

  /** A release, or the system taking the pointer away (pointercancel), which saves nothing. */
  pointerUpHandler = (e: PointerEvent) => {
    if (this.touches.delete(e.pointerId) && this.pinching) {
      // a pinch lasts until every finger is up, so the last one down never starts drawing
      this.pinching = this.touches.size > 0;
      return;
    }
    if (e.pointerId !== this.activePointer) return;
    if (e.type === "pointercancel") {
      this.cancelGesture();
      return;
    }
    const down = this.lastDown!;
    const tapped = this.waiting;
    this.activePointer = null;
    this.waiting = false;
    // a finger that never left its spot: press and release happen now, as one click where it landed
    if (tapped) this.mouseDownHandler(down);
    this.mouseUpHandler(tapped ? down : e);
    if (down.pointerType === "mouse") return;

    if (this.cursor) {
      // no finger, no eraser ring
      this.cursor = null;
      this.requestPaint();
    }
    // browsers don't agree on sending dblclick for a finger or pen, so two taps are counted here
    const press: Press = { from: this.screenPointOf(down), to: this.screenPointOf(e), start: down.timeStamp, end: e.timeStamp };
    const double = this.lastTap !== null && isDoubleTap(this.lastTap, press);
    this.lastTap = double ? null : press;
    if (double) this.doubleAt(this.pointOf(down));
  };

  /**
   * Drop what the pointer in charge began and save nothing: a second finger
   * landed, a pen took over, or the system took the pointer away.
   */
  private cancelGesture() {
    this.activePointer = null;
    this.waiting = false;
    this.panFrom = null;
    this.clicked = false;
    this.lastErasePoint = null;
    this.marquee = null;
    // a move or resize was only ever local: the shapes, their arrows and the arrows' words go back as they were
    const originals = this.resizing?.originals ?? this.dragOriginals;
    if (originals.size > 0) {
      this.applyShapes([...originals.values(), ...this.followers.flatMap((f) => [f.shape, ...f.words])]);
    }
    this.dragOriginals = new Map();
    this.resizing = null;
    if (this.currentStrokeId) {
      // said a second time, a stroke's start empties its preview on other screens
      this.send({ type: "stroke_start", strokeId: this.currentStrokeId, color: this.currentColor, roomId: this.roomId });
    }
    this.endStroke();
    this.canvas.style.cursor = this.spaceHeld ? "grab" : this.cursorForTool();
    this.requestPaint();
  }

  /** Kept on mousedown, where preventDefault is known to stop a middle click's autoscroll. */
  private panGuard = (e: MouseEvent) => {
    if (e.button === 1 || this.spaceHeld || this.selectedTool === "hand") e.preventDefault();
  };

  /**
   * Record where the drag began. Only the pencil does more than that: it is
   * the one tool that streams to other people while it is being drawn, so it
   * announces itself here.
   */
  mouseDownHandler = (e: MouseEvent) => {
    // Panning comes before every tool: middle mouse, or space held. Checked
    // first because the gesture should work whatever is selected - reaching
    // for the move tool to scroll is exactly what an infinite canvas is
    // meant to avoid.
    if (e.button === 1 || this.spaceHeld || this.selectedTool === "hand") {
      this.panFrom = this.screenPointOf(e);
      this.canvas.style.cursor = "grabbing";
      return;
    }
    // any other non-primary button is not ours
    if (e.button !== 0) return;

    this.clicked = true;
    this.start = this.pointOf(e);
    // preview runs from start to pointer; same point until the first move
    this.pointer = this.start;
    // text is placed by a double click - see dblClickHandler. Opening the
    // editor from mousedown as well would unmount the one already being typed
    // in (the key changes), so the text would be discarded on the very click
    // meant to commit it. clicked goes back to false so no preview is drawn
    // while someone types.
    if (this.selectedTool === "text") {
      this.clicked = false;
      return;
    }
    else if(this.selectedTool === "eraser") {
      // start the path here, or the first move would sweep all the way from
      // wherever the previous erase drag happened to end
      this.lastErasePoint = this.pointOf(e);
      this.eraseAt(this.pointOf(e));
    } else if(this.selectedTool === "select") {
      // Handles first, before any shape test. A grip sits on the outline, so
      // the shape's own hit test would claim the press and start a move -
      // order is what decides which gesture you get.
      const selectionBox = this.selectionBounds();
      const handle = selectionBox
          ? handleAt(selectionBox, this.pointOf(e), this.grab(HANDLE_GRAB))
          : null;
      if (selectionBox && handle) {
        const opposite = handlesOf(selectionBox).find(
          (c) => c.corner === OPPOSITE[handle.corner]
        )!;
        const originals = new Map<string, Shape>();
        for (const shape of this.existingShapes) {
          // deep, for the same reason a drag clones: the three point-based
          // types would otherwise share their points array with the board
          if (this.selectedIds.has(shape.id)) {
            originals.set(shape.id, structuredClone(shape));
          }
        }
        this.resizing = {
          originals,
          corner: handle.corner,
          anchor: { x: opposite.x, y: opposite.y },
          bounds: selectionBox,
        };
        this.followers = followersOf(this.existingShapes, new Set(originals.keys()), boundsOf);
        this.requestPaint();
        return;
      }

      // outline first, then the inside: pressing in the middle of a rectangle
      // is a grab, not the start of a rubber band
      const hit =
        hitTest(this.existingShapes, this.pointOf(e), this.grab(SELECT_TOLERANCE)) ??
        hitTestInside(this.existingShapes, this.pointOf(e));
      // shift extends the selection; without it a click starts a new one
      const additive = e.shiftKey;

      if (!hit && !additive && this.pointInSelection(this.pointOf(e))) {
        // inside what is already selected: move it. Shift is excluded so a
        // shift-drag can still sweep an area that overlaps the selection.
        this.beginDrag();
      } else if (!hit) {
        // empty canvas: sweep an area instead. A plain click here clears the
        // selection, a shift-drag adds to it.
        if (!additive) this.selectedIds.clear();
        this.marquee = { from: this.pointOf(e), to: this.pointOf(e) };
      } else if (additive) {
        // toggle, so a shift-click can take a shape back out of a selection
        if (this.selectedIds.has(hit.id)) {
          this.selectedIds.delete(hit.id);
        } else {
          this.selectedIds.add(hit.id);
        }
        // a click that deselected must not then drag what it removed
        if (this.selectedIds.has(hit.id)) this.beginDrag();
      } else {
        // pressing on something already selected drags the whole selection;
        // pressing on anything else selects just that and drags it
        if (!this.selectedIds.has(hit.id)) {
          this.selectedIds.clear();
          this.selectedIds.add(hit.id);
        }
        this.beginDrag();
      }
      this.requestPaint();
    }
    else if (this.drawsStroke()) {
      this.endStroke();
      this.currentStrokeId = newId();
      this.currentStroke = [this.pointOf(e)];
      this.send({
        type: "stroke_start",
        strokeId: this.currentStrokeId,
        color: this.currentColor,
        roomId: this.roomId,
      });
      // Send points in batches on a timer instead of per mouse move (fast
      // mice report 100+/s; ~30 frames/s looks identical).
      this.strokeTimer = setInterval(() => this.sendStrokePoints(), STROKE_SEND_MS);
    }
  };

  /**
   * A double click with the text tool opens the editor at that point.
   *
   * Double click rather than a single one so a stray click on the board does
   * not leave an editor open, and so the gesture stays available to "edit the
   * text under the cursor" later.
   *
   * Nothing happens here without a listener: React registers one through
   * setOnTextRequest, and owns the editor itself.
   */
  dblClickHandler = (e: MouseEvent) => {
    // after a finger or pen, the two taps were already counted in pointerUpHandler
    if (this.lastDown && this.lastDown.pointerType !== "mouse" && e.timeStamp - this.lastDown.timeStamp < 1000) return;
    this.doubleAt(this.pointOf(e));
  };

  /** What a double click or a double tap does at a point of the board. */
  private doubleAt(at: Point) {
    if (this.selectedTool === "text") {
      const texts = this.existingShapes.filter((s) => s.type === "text");
      const hit = hitTest(texts, at, 4);
      if (hit && hit.type === "text") {
        this.editingId = hit.id;
        this.requestPaint();                           // hide it while the editor is open
        this.onTextRequest?.({ at: { x: hit.x, y: hit.y }, shape: hit });
      } else {
        this.onTextRequest?.({ at });
      }
      return;
    }

    // With any other tool, a double click on a shape picks it up: reaching for
    // something you can already see should not require finding the right tool
    // first. The same two tests the select tool uses, so a double click grabs
    // exactly what a click with that tool would have. A box or circle also
    // opens its words for editing.
    //
    // The eraser is excluded - its first click has already deleted whatever
    // was there, and selecting the next thing underneath would be a surprise.
    // So are the pencils: each click has left a dot, and two quick taps are
    // how a colon is written.
    if (this.selectedTool === "eraser" || this.drawsStroke()) return;

    const hit =
      hitTest(this.existingShapes, at, this.grab(SELECT_TOLERANCE)) ??
      hitTestInside(this.existingShapes, at);
    if (!hit) return;

    this.selectedTool = "select";
    this.selectedIds.clear();
    this.selectedIds.add(hit.id);
    this.canvas.style.cursor = "default";
    this.onToolChange?.("select");
    this.requestPaint();
    if (hit.type === "rect" || hit.type === "circle") this.editLabelOf(hit);
  }

  /**
   * Commit the drag as a shape: add it locally for an instant result, then
   * send it. The server stores it and echoes it back, and the echo is ignored
   * because the id is already in shapeIds.
   */
  mouseUpHandler = (e: MouseEvent) => {
    if (this.panFrom) {
      this.panFrom = null;
      this.canvas.style.cursor = this.spaceHeld ? "grab" : this.cursorForTool();
      return;
    }

    // this fires for every release in the page now, so a drag that never began
    // on the canvas must not commit anything: without this, a mousedown on the
    // toolbar released over the board would draw a shape from a stale origin
    const wasClicked = this.clicked;
    this.clicked = false;
    this.lastErasePoint = null;
    // The gesture is over; the shapes stay selected, so selectedIds is left
    // alone. Read into locals and cleared here so every exit path below ends
    // the drag - stale originals would have a later mousemove translating
    // shapes nobody is dragging.
    const dragged = this.dragOriginals;
    const marquee = this.marquee;
    const resizing = this.resizing;
    this.dragOriginals = new Map();
    this.marquee = null;
    this.resizing = null;
    if (!wasClicked) return;
    // always clear the drag preview
    this.requestPaint();

    if (this.selectedTool === "select") {
      if (resizing) {
        // a press on a grip that never moved changed nothing, and a write per
        // click would be a row update for every missed grab
        const at = this.pointOf(e);
        if (at.x !== this.start.x || at.y !== this.start.y) {
          const { originals, corner, anchor, bounds } = resizing;
          const { sx, sy, uniform } = scaleFactors(bounds, corner, anchor, this.pointOf(e));
          const resized = [...originals.values()].map((o) => scale(o, anchor, sx, sy, uniform));
          // the whole selection and the arrows it takes along in one message, however large it is
          this.updateShapes([...resized, ...follow(this.followers, resized, boundsOf)]);
        }
        return;
      }

      if (marquee) {
        // a sweep that never moved is just a click on empty canvas, which has
        // already cleared the selection in mousedown
        const area = boundsBetween(marquee.from, this.pointOf(e));
        for (const shape of shapesInBounds(this.existingShapes, area)) {
          this.selectedIds.add(shape.id);
        }
        this.requestPaint();
        return;
      }

      const moved = this.pointOf(e);
      const dx = moved.x - this.start.x;
      const dy = moved.y - this.start.y;
      // a click that selected without moving: nothing to broadcast, and a
      // write per click would be a row update for every selection
      if (dragged.size > 0 && (dx !== 0 || dy !== 0)) {
        const moved = [...dragged.values()].map((o) => translate(o, dx, dy));
        // the whole selection and the arrows it takes along in one message, however large it is
        this.updateShapes([...moved, ...follow(this.followers, moved, boundsOf)]);
      }
      // select never builds a shape, so it stops before the chain below
      return;
    }

    // text commits from the editor's blur, never from a mouseup
    if (this.selectedTool === "text") return;

    const released = this.pointOf(e);
    const width = released.x - this.start.x;
    const height = released.y - this.start.y;

    const selectedTool = this.selectedTool;
    // the client names the shape, so the echo of it is recognisable as our own
    const id = newId();
    const start = this.dragStart();
    const end = this.pointOf(e);
    let shape: Shape | null = null;
    // the stroke a smart pencil's shape was read from
    let stroke: Shape | null = null;

    const rectKind = this.rectKind();
    const circleKind = this.circleKind();
    if (selectedTool === "rect" || rectKind) {
      shape = {
        id,
        type: "rect",
        x: this.start.x,
        y: this.start.y,
        height,
        width,
        color: this.currentColor,
        // left off a plain rectangle, so its stored row is unchanged
        ...(rectKind && { kind: rectKind }),
      };
    } else if (selectedTool === "circle" || circleKind) {
      const { centerX, centerY, radius } = circleFromDrag(start, end);
      shape = {
        id,
        type: "circle",
        radius,
        centerX,
        centerY,
        color: this.currentColor,
        ...(circleKind && { kind: circleKind }),
      };
    } else if (this.drawsStroke()) {
      // no stroke began (the tool changed mid-press): nothing to keep
      if (this.currentStroke.length === 0) {
        this.endStroke();
        return;
      }
      // a tap is a dot. A stroke is stored with two ends, so a dot's one point is both
      const drawn = this.currentStroke.length === 1 ? [this.currentStroke[0]!, this.currentStroke[0]!] : this.currentStroke;
      // Drop redundant points. Half-pixel tolerance keeps the same pixels;
      // it's loosened only if the stroke would exceed the server's point cap.
      let tolerance = this.px(0.5);
      let points = simplifyStroke(drawn, tolerance);
      while (points.length > MAX_POINTS) {
        tolerance *= 2;
        points = simplifyStroke(drawn, tolerance);
      }
      shape = {
        id,
        type: "pencil",
        points,
        color: this.currentColor,
      };
      // the smart pencil saves what is clearly a shape as that shape, and keeps the stroke for Undo
      const found = selectedTool === "smartPencil" ? recognise(drawn, this.px(1), SNAP_LOG) : null;
      if (found) {
        stroke = shape;
        shape = { ...found, id: newId(), color: this.currentColor };
      }
    } else if (selectedTool === "line") {
      // a click with no drag would store a zero-length shape: invisible, and
      // nearly impossible to erase later
      if (Math.hypot(width, height) < 4) return;
      shape = {
        id,
        type: "line",
        points: [start, end],
        color: this.currentColor,
      };
    } else {
      // the same router the preview used, so what is saved is what was shown
      const points = this.arrowPoints(start, end);
      if (points) {
        if (Math.hypot(width, height) < 4) return;
        shape = { id, type: "arrow", points, color: this.currentColor };
      }
    }

    if (!shape) {
      this.endStroke();
      return;
    }

    // A click rather than a drag: the shape has no size. Committing it would
    // put an invisible row in the database that still sits in the z-order,
    // above everything drawn before it, swallowing clicks at that point.
    // Dropping it silently is right - the person did not mean to draw.
    // A pencil's mark is kept however small: it is a dot, painted as one, and
    // writing needs them (an i, a full stop, a decimal point).
    if (shape.type !== "pencil" && isDegenerate(shape, this.px(MIN_SIZE))) {
      this.endStroke();
      return;
    }

    // before endStroke: the commit carries the stroke id so receivers swap preview for shape
    this.commitShape(shape);
    this.endStroke();
    if (stroke) {
      const shapeId = shape.id;
      this.lastSnap = { shapeId, stroke };
      const name = SNAP_NAMES[shape.type === "rect" ? (shape.kind ?? "rect") : shape.type];
      this.onNotice?.(`Made it ${name}`, "success", { label: "Undo", run: () => this.unsnap(shapeId) });
    }
  };

  /** Takes the latest snap back: its shape goes, and the stroke as it was drawn is saved in its place. */
  private unsnap(shapeId: string) {
    const snap = this.lastSnap;
    if (snap?.shapeId !== shapeId) return;
    this.lastSnap = null;
    // erased or cleared since: nothing to put a stroke in place of
    if (!this.shapeIds.has(shapeId)) return;
    this.deleteShapes([shapeId]);
    this.commitShape(snap.stroke);
  }

  /**
   * Handles pan, hover, drag, resize, erase and draw. Nothing is painted
   * here: branches update state and call requestPaint(), and paint() draws
   * the in-progress shape from `pointer`. Only the pencil sends anything;
   * the other tools stay local until mouseup.
   */
  mouseMoveHandler = (e: MouseEvent) => {
    // a pan in progress owns the gesture; nothing else should react
    if (this.panFrom) {
      const now = this.screenPointOf(e);
      // the one place a screen delta is the right thing: the board should
      // keep pace with the hand exactly, so the world distance it moves is
      // that screen distance divided by the zoom
      this.setCamera({
        ...this.camera,
        scrollX: this.camera.scrollX + (now.x - this.panFrom.x) / this.camera.zoom,
        scrollY: this.camera.scrollY + (now.y - this.panFrom.y) / this.camera.zoom,
      });
      this.panFrom = now;
      return;
    }

    // computed once per event
    const at = this.pointOf(e);
    this.pointer = at;

    // the eraser draws its reach under the cursor, so it needs the position on
    // every move - not only while the button is held
    if (this.selectedTool === "eraser") {
      this.cursor = at;
      if (!this.clicked) this.requestPaint();
    }

    // with the select tool, the cursor is the only hint that a shape can be
    // picked up - there are no handles on it yet
    if (this.selectedTool === "select") {
      if (this.resizing) {
        const corner = this.resizing.corner;
        if (corner === "n" || corner === "s") {
          this.canvas.style.cursor = "ns-resize";
        } else if (corner === "e" || corner === "w") {
          this.canvas.style.cursor = "ew-resize";
        } else {
          // read from where the cursor is now, not from the corner that was
          // grabbed: dragging through the anchor turns an se grip into a sw
          // one, and the arrow has to turn with it
          const dx = at.x - this.resizing.anchor.x;
          const dy = at.y - this.resizing.anchor.y;
          this.canvas.style.cursor =
            dx >= 0 === dy >= 0 ? "nwse-resize" : "nesw-resize";
        }
      } else if (this.dragOriginals.size > 0) {
        this.canvas.style.cursor = "grabbing";
      } else {
        const corner = this.hoveredHandle(at);
        if (corner) {
          // diagonal cursor for corner grips, single-axis for edges
          this.canvas.style.cursor = RESIZE_CURSOR[corner];
        } else {
          const over =
            hitTest(this.existingShapes, at, this.px(SELECT_TOLERANCE)) ??
            hitTestInside(this.existingShapes, at);
          this.canvas.style.cursor =
            over || this.pointInSelection(at) ? "grab" : "default";
        }
      }
    }

    if (!this.clicked) return;

    // a resize in progress: the anchor is fixed and the cursor is the corner
    // being dragged, so the two define the new box
    if (this.resizing) {
      const { originals, corner, anchor, bounds } = this.resizing;
      // one pair of factors for the whole selection, from the box as it was at
      // mousedown - computing them from the shrinking box each frame would
      // compound, and the shapes would run away from the cursor
      const { sx, sy, uniform } = scaleFactors(bounds, corner, anchor, at);
      const resized: Shape[] = [];
      for (const original of originals.values()) {
        resized.push(scale(original, anchor, sx, sy, uniform));
      }
      // local only - the new geometry goes out once, on mouseup
      this.applyShapes([...resized, ...follow(this.followers, resized, boundsOf)]);
      return;
    }

    // a drag in progress: recompute every position from the originals and the
    // total offset since mousedown, never from the offset since the last move
    if (this.dragOriginals.size > 0) {
      const dx = at.x - this.start.x;
      const dy = at.y - this.start.y;
      // local only - the moves go out once, on mouseup
      const moved: Shape[] = [];
      for (const original of this.dragOriginals.values()) {
        moved.push(translate(original, dx, dy));
      }
      this.applyShapes([...moved, ...follow(this.followers, moved, boundsOf)]);
      return;
    }

    // sweeping an area: only the band itself changes, the shapes do not
    if (this.marquee) {
      this.marquee = { from: this.marquee.from, to: at };
      this.requestPaint();
      return;
    }

    if (this.selectedTool === "eraser") {
      // Sample along the cursor's path since the last event: a fast swipe
      // jumps 40px+ and would skip thin shapes.
      const from = this.lastErasePoint ?? this.dragStart();
      const steps = Math.max(1, Math.ceil(Math.hypot(at.x - from.x, at.y - from.y) / 4));
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        this.eraseAt({
          x: from.x + (at.x - from.x) * t,
          y: from.y + (at.y - from.y) * t,
        });
      }
      this.lastErasePoint = at;
    } else if (this.drawsStroke() && this.currentStrokeId) {
      this.currentStroke.push(at);
      // sent by the timer started on mousedown
      this.strokeOutbox.push(at);
    }

    // paint() draws the in-progress shape from `pointer`
    this.requestPaint();
  };
  /**
   * Board shortcuts. Listens on window, because a canvas cannot take focus and
   * so never receives a key event of its own.
   *
   * Both keys are inert while nothing is selected, which leaves Backspace and
   * Escape doing their normal thing everywhere else on the page.
   */
  keyboardHandler = (e : KeyboardEvent) => {
    // Listening on window means every keystroke in the page arrives here,
    // including ones meant for a field: Backspace while someone is typing is a
    // correction, not a request to delete the selected shape. TextOverlay also
    // stops propagation, but that only covers that one textarea - this covers
    // any field added later.
    if (isTypingTarget(document.activeElement)) return;

    const key = e.key
    if(this.selectedIds.size > 0) {
      if(key === "Backspace" || key ==="Delete") {
        // only this key, and only once it is going to act: Backspace is
        // browser back-navigation in some contexts
        e.preventDefault();
        // copied first: deleteShapes removes each id from selectedIds through
        // forgetShape, so passing the live set would mutate while iterating
        this.deleteShapes([...this.selectedIds]);
        this.selectedIds.clear();
      } else if(key === "Escape") {
        // handled, so the changes note waits for the next Escape
        e.preventDefault();
        this.selectedIds.clear();
        this.repaint()
      } else if (key === "Enter" && this.selectedIds.size === 1) {
        // the keyboard's way to a shape's words, as a double click is the mouse's
        const [id] = this.selectedIds;
        const shape = this.existingShapes.find((s) => s.id === id);
        if (shape?.type === "rect" || shape?.type === "circle") {
          e.preventDefault();
          this.editLabelOf(shape);
        }
      }
    }
  }
}
