import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mockGenerate } from "../../src/ai/adapters/mock";
import { DRAW_TOOLS, toShapes } from "../../src/ai/drawTools";
import { CHUNKER, MAX_PIECES, NEAR, PIECE_CHARS, chunksOf, type Piece, type Stored } from "../../src/search/chunks";

const NONE = new Map<string, string>();
const box = (id: string, x: number, y: number, label?: string, width = 120, height = 60): Stored => ({
  id,
  type: "rect",
  data: { x, y, width, height, color: "ink", ...(label !== undefined && { label }) },
});
const circle = (id: string, centerX: number, centerY: number, label?: string, radius = 40): Stored => ({
  id,
  type: "circle",
  data: { centerX, centerY, radius, color: "ink", ...(label !== undefined && { label }) },
});
const words = (id: string, x: number, y: number, text: string, fontSize = 20): Stored => ({ id, type: "text", data: { x, y, text, fontSize, fontFamily: "sans-serif", color: "ink" } });
const image = (id: string, x: number, y: number, hash: string): Stored => ({ id, type: "image", data: { x, y, width: 200, height: 150, color: "ink", hash } });
const line = (id: string, type: "arrow" | "line" | "pencil", ...points: [number, number][]): Stored => ({ id, type, data: { points: points.map(([x, y]) => ({ x, y })), color: "ink" } });
const read = (shapes: Stored[], title = "Board") => chunksOf(shapes, NONE, title);
const texts = (pieces: Piece[]) => pieces.map((p) => p.text);

/** The mock's drawing for a prompt, as stored shapes, moved by `dx`. */
function drawn(prompt: string, name: string, dx = 0): Stored[] {
  const { toolCalls } = mockGenerate({ system: "", prompt, tools: DRAW_TOOLS, maxTokens: 1 }, "mock-large");
  return toShapes(toolCalls).shapes.map(({ type, data }, i) => {
    const d = data as Record<string, unknown> & { points?: { x: number; y: number }[] };
    const moved = d.points ? { points: d.points.map((p) => ({ x: p.x + dx, y: p.y })) } : "centerX" in d ? { centerX: (d.centerX as number) + dx } : { x: (d.x as number) + dx };
    return { id: `${name}:${String(i).padStart(3, "0")}`, type, data: { ...d, ...moved } };
  });
}

/** Left and right of some stored shapes, measuring text as the reader does. */
function span(shapes: Stored[]): { left: number; right: number } {
  const xs = shapes.flatMap(({ type, data }) => {
    const d = data as Record<string, number> & { points?: { x: number }[]; text?: string };
    if (d.points) return d.points.map((p) => p.x);
    if (type === "circle") return [d.centerX! - d.radius!, d.centerX! + d.radius!];
    if (type === "text") return [d.x!, d.x! + Math.max(...d.text!.split("\n").map((l) => l.length)) * d.fontSize! * 0.55];
    return [d.x!, d.x! + d.width!];
  });
  return { left: Math.min(...xs), right: Math.max(...xs) };
}

function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("chunksOf: labels, free text and described images have words; an empty box, an undescribed image and freehand have none", () => {
  const pieces = chunksOf(
    [
      box("a", 0, 0, "Rate limiter"),
      circle("b", 1040, 40, "Start"),
      words("c", 2000, 0, "Token bucket"),
      image("d", 3000, 0, "described"),
      box("e", 4000, 0),
      image("f", 5000, 0, "undescribed"),
      line("g", "pencil", [6000, 0], [6050, 50]),
    ],
    new Map([["described", "A red bicycle."]]),
    "Board",
  );
  assert.deepEqual(pieces.map((p) => [p.shapeIds, p.text, p.folded]), [
    [["a"], "Rate limiter", "rate limiter"],
    [["b"], "Start", "start"],
    [["c"], "Token bucket", "token bucket"],
    [["d"], "A red bicycle.", "a red bicycle."],
  ]);
});

test("chunksOf: shapes within NEAR of each other are one piece, further apart they are two", () => {
  const gap = (px: number) => read([box("a", 0, 0, "Left"), box("b", 120 + px, 0, "Right")]);
  assert.deepEqual(texts(gap(20)), ["Left\nRight"]);
  assert.deepEqual(texts(gap(NEAR)), ["Left\nRight"]);
  assert.deepEqual(texts(gap(NEAR + 1)), ["Left", "Right"]);
  assert.deepEqual(texts(gap(40)), ["Left", "Right"]);
  // up and down as well as across, and overlapping
  assert.deepEqual(texts(read([box("a", 0, 0, "Above"), box("b", 0, 60 + 20, "Below")])), ["Above\nBelow"]);
  assert.deepEqual(texts(read([box("a", 0, 0, "Under"), box("b", 60, 30, "Over")])), ["Under\nOver"]);
});

test("chunksOf: an arrow joins what its ends touch, and nothing it only passes", () => {
  const far = [box("a", 0, 0, "Client"), box("b", 600, 0, "Server")];
  assert.deepEqual(texts(read(far)), ["Client", "Server"]);
  assert.deepEqual(texts(read([...far, line("x", "arrow", [120, 30], [600, 30])])), ["Client\nServer"]);
  // an end 10px short of a box is still on it, 20px short isn't
  assert.deepEqual(texts(read([...far, line("x", "line", [130, 30], [590, 30])])), ["Client\nServer"]);
  assert.deepEqual(texts(read([...far, line("x", "arrow", [140, 30], [600, 30])])), ["Client", "Server"]);
  // a box 10px under the arrow's middle isn't joined by it
  const passed = read([...far, line("x", "arrow", [120, 30], [600, 30]), box("c", 300, 40, "Bystander", 100, 50)]);
  assert.deepEqual(texts(passed), ["Client\nServer", "Bystander"]);
  // a bent arrow counts by its two ends, not its corners
  const bent = read([...far, box("c", 300, 300, "Corner", 100, 50), line("x", "arrow", [60, 60], [60, 310], [290, 310], [290, 500])]);
  assert.deepEqual(texts(bent), ["Client", "Server", "Corner"]);
});

test("chunksOf: words beside an arrow belong to its piece", () => {
  const flow = [box("a", 0, 0, "Valid?"), box("b", 600, 0, "Signed in"), line("x", "arrow", [120, 30], [600, 30])];
  assert.deepEqual(texts(read([...flow, words("y", 340, 0, "Yes")])), ["Valid?\nYes\nSigned in"]);
  assert.deepEqual(read([...flow, words("y", 340, 0, "Yes")])[0]!.shapeIds, ["a", "y", "b"]);
  assert.deepEqual(texts(read([...flow, words("y", 340, -100, "Elsewhere")])), ["Elsewhere", "Valid?\nSigned in"]);
  // words beside an arrow to nowhere still travel with it
  assert.deepEqual(texts(read([box("a", 0, 0, "Valid?"), line("x", "arrow", [120, 30], [600, 30]), words("y", 340, 0, "No")])), ["Valid?\nNo"]);
});

test("chunksOf: a box drawn round others is one piece with them, with words of its own or without", () => {
  const inside = [box("a", 40, 80, "Web"), box("b", 340, 80, "API"), box("c", 640, 80, "Queue")];
  assert.deepEqual(texts(read(inside)), ["Web", "API", "Queue"]);
  assert.deepEqual(texts(read([box("g", 0, 0, "Backend", 800, 400), ...inside])), ["Backend\nWeb\nAPI\nQueue"]);
  // a frame with its title written along its top, as the AI draws a group
  const framed = read([box("g", 0, 0, undefined, 800, 400), words("t", 10, 8, "Backend"), ...inside]);
  assert.deepEqual(texts(framed), ["Backend\nWeb\nAPI\nQueue"]);
  assert.deepEqual(framed[0]!.shapeIds, ["t", "a", "b", "c"]);
  // a circle or an undescribed picture frames things too: three notes with arrows onto one picture
  const notes = [box("n1", -300, 0, "Wheel"), box("n2", -300, 200, "Saddle"), line("x1", "arrow", [-180, 30], [50, 40]), line("x2", "arrow", [-180, 230], [80, 100])];
  assert.deepEqual(texts(read(notes)), ["Wheel", "Saddle"]);
  assert.deepEqual(texts(read([...notes, image("pic", 0, 0, "undescribed")])), ["Wheel\nSaddle"]);
  // two frames 40px apart, as the AI spaces sticky-note frames, stay two pieces
  const pair = [box("f1", 0, 0, undefined, 300, 200), box("in1", 20, 20, "Left note"), box("f2", 340, 0, undefined, 300, 200), box("in2", 360, 20, "Right note")];
  assert.deepEqual(texts(read(pair)), ["Left note", "Right note"]);
});

test("chunksOf: inside a frame each cluster is read in one run, and a full piece ends between clusters", () => {
  // two columns side by side in one frame: read down one, then down the other, not across both
  const column = (name: string, x: number, labels: string[]) => labels.map((label, i) => box(`${name}${i}`, x, 40 + i * 70, label));
  const columns = [...column("l", 40, ["Sign up", "Verify email", "Welcome"]), ...column("r", 640, ["Cancel", "Refund", "Goodbye"])];
  assert.deepEqual(texts(read([box("f", 0, 0, undefined, 900, 300), ...columns])), ["Sign up\nVerify email\nWelcome\nCancel\nRefund\nGoodbye"]);
  assert.deepEqual(texts(read(columns)), ["Sign up\nVerify email\nWelcome", "Cancel\nRefund\nGoodbye"]);
  // a frame round the whole board: clusters share pieces in reading order, and none is split while it fits one
  const long = (n: number) => `${n} ${"word ".repeat(140).trim()}`;
  const clusters = [0, 1, 2].flatMap((c) => [box(`c${c}a`, c * 1000, 100, long(c * 2), 400, 60), box(`c${c}b`, c * 1000, 170, long(c * 2 + 1), 400, 60)]);
  const backdrop = read([box("back", -100, -100, undefined, 3000, 600), ...clusters]);
  assert.deepEqual(backdrop.map((p) => p.shapeIds), [["c0a"], ["c0b"], ["c1a"], ["c1b"], ["c2a"], ["c2b"]]);
  const short = [0, 1, 2].flatMap((c) => [box(`c${c}a`, c * 1000, 100, long(c * 2).slice(0, 400), 400, 60), box(`c${c}b`, c * 1000, 170, long(c * 2 + 1).slice(0, 400), 400, 60)]);
  assert.deepEqual(read([box("back", -100, -100, undefined, 3000, 600), ...short]).map((p) => p.shapeIds), [["c0a", "c0b"], ["c1a", "c1b"], ["c2a", "c2b"]]);
});

test("chunksOf: a line resting on another joins them, so a sequence diagram holds together", () => {
  const lifelines = [box("a", 0, 0, "Shopper"), line("la", "line", [60, 60], [60, 400]), box("b", 400, 0, "API"), line("lb", "line", [460, 60], [460, 400])];
  assert.deepEqual(texts(read(lifelines)), ["Shopper", "API"]);
  assert.deepEqual(texts(read([...lifelines, line("m", "arrow", [60, 200], [460, 200])])), ["Shopper\nAPI"]);
});

test("chunksOf: each of the AI's own drawings is read as it was drawn", () => {
  const one = (prompt: string, ...has: string[]) => {
    const pieces = read(drawn(prompt, "g"));
    assert.equal(pieces.length, 1, `${prompt}: ${JSON.stringify(texts(pieces))}`);
    for (const label of has) assert.ok(pieces[0]!.text.split("\n").includes(label), `${prompt} has ${label}: ${pieces[0]!.text}`);
  };
  one("a login flow", "Start", "Enter password", "Valid?", "Yes", "No", "Signed in", "End");
  one("an org chart", "Ada Park CEO", "CTO", "Web team", "Operations");
  one("a mind map", "Machine learning", "Supervised", "PyTorch");
  one("a sequence diagram", "Shopper", "Payments", "POST /orders", "Save order", "Show receipt");
  one("a wireframe of a login screen", "Welcome back", "Forgot password?", "Design review at 3pm", "New post");
  one("a dashboard", "Acme Analytics", "Revenue by day", "Export CSV");
  one("two boxes", "Client", "API");

  const notes = read(drawn("brainstorm launch risks", "g"));
  assert.deepEqual(
    notes.map((p) => p.text.split("\n")[0]),
    ["Technical", "People", "Market"],
  );
  assert.ok(notes[0]!.text.includes("Data migration loses records") && notes[2]!.text.includes("Too pricey for students"));
});

test("chunksOf: two drawings placed side by side stay two pieces", () => {
  const flow = drawn("a login flow", "a");
  const apart = (px: number) => {
    const org = drawn("an org chart", "b");
    return read([...flow, ...drawn("an org chart", "b", span(flow).right + px - span(org).left)]);
  };
  // 60px is how far apart the browser puts them, 30px the nearest it lets one come
  for (const px of [60, 30]) {
    const pieces = apart(px);
    assert.equal(pieces.length, 2, `${px}px: ${JSON.stringify(texts(pieces))}`);
    assert.ok(pieces.some((p) => p.text.includes("Valid?") && !p.text.includes("CTO")) && pieces.some((p) => p.text.includes("CTO") && !p.text.includes("Valid?")));
  }
});

test("chunksOf: a piece reads in rows, top to bottom and left to right", () => {
  // ids run against the reading order, so it's position that decides
  const grid = [box("a", 140, 80, "four"), box("b", 0, 80, "three"), box("c", 140, 0, "two"), box("d", 0, 0, "one")];
  assert.deepEqual(texts(read(grid)), ["one\ntwo\nthree\nfour"]);
  // a few pixels' difference in height is still one row
  assert.deepEqual(texts(read([box("a", 140, 0, "second"), box("b", 0, 9, "first")])), ["first\nsecond"]);
  // pieces come in the same order
  assert.deepEqual(texts(read([box("a", 0, 900, "low"), box("b", 900, 0, "high right"), box("c", 0, 0, "high left")])), ["high left", "high right", "low"]);
});

test("chunksOf: spaces and line breaks in a shape's words become single spaces, and one character has one form", () => {
  assert.deepEqual(texts(read([words("a", 0, 0, "  Ada   Park\n\n CEO\t")])), ["Ada Park CEO"]);
  // "é" as one character and as "e" with an accent; a full-width "Ａ"
  const [piece] = read([words("a", 0, 0, "Café ＡBC")]);
  assert.equal(piece!.text, "Café ABC");
  assert.equal(piece!.folded, "café abc");
});

test("chunksOf: long text is cut at spaces into parts that name its shape", () => {
  const vocabulary = ["rate", "limiting", "token", "bucket", "requests", "minute", "throttle", "queue"];
  const random = seeded(7);
  const long = Array.from({ length: 800 }, () => vocabulary[Math.floor(random() * vocabulary.length)]!).join(" ");
  assert.ok(long.length > 5000);
  const pieces = read([words("long", 0, 0, long)]);
  assert.ok(pieces.length >= 5, String(pieces.length));
  for (const piece of pieces) {
    assert.deepEqual(piece.shapeIds, ["long"]);
    assert.ok(piece.text.length <= PIECE_CHARS, String(piece.text.length));
    assert.ok(piece.text.split(" ").every((word) => vocabulary.includes(word)), "no word is cut in two");
  }
  assert.equal(texts(pieces).join(" "), long);

  // a word with nowhere to cut is cut anyway, and never through an emoji; parts that read the same are one piece
  const solid = read([words("solid", 0, 0, `a${"😀".repeat(2000)}`)]);
  assert.ok(solid.length >= 2 && solid.every((p) => p.text.length <= PIECE_CHARS && /^a?(😀)+$/u.test(p.text)), JSON.stringify(solid.map((p) => p.text.length)));
});

test("chunksOf: a group over the size limit is cut between its shapes", () => {
  const column = Array.from({ length: 30 }, (_, i) => box(`n${String(i).padStart(2, "0")}`, 0, i * 70, `${String(i).padStart(2, "0")} ${"word ".repeat(19).trim()}`, 400, 60));
  const pieces = read(column);
  assert.ok(pieces.length > 1);
  assert.ok(pieces.every((p) => p.text.length <= PIECE_CHARS));
  // every shape is in exactly one piece, whole, in order
  assert.deepEqual(pieces.flatMap((p) => p.shapeIds), column.map((s) => s.id));
  assert.ok(pieces.every((p) => p.text.split("\n").length === p.shapeIds.length));
});

test("chunksOf: past the limit on pieces, the wordiest are kept", () => {
  const scattered = Array.from({ length: 300 }, (_, i) => words(`w${i}`, (i % 20) * 5000, Math.floor(i / 20) * 500, "x".repeat(1 + ((i * 37) % 300))));
  const pieces = read(scattered);
  assert.equal(pieces.length, MAX_PIECES);
  const lengths = scattered.map((s) => (s.data as { text: string }).text.length).sort((a, b) => b - a);
  assert.equal(Math.min(...pieces.map((p) => p.text.length)), lengths[MAX_PIECES - 1]);
});

test("chunksOf: the same shapes in any order give the same pieces", () => {
  const labels = ["Rate limiter", "Token bucket", "API", "Queue", "Cache", "Sign in", "Valid?", "Yes", "No", "Ship it", "Review\nnotes"];
  for (let seed = 1; seed <= 50; seed++) {
    const random = seeded(seed);
    const at = () => [Math.floor(random() * 1500), Math.floor(random() * 1000)] as [number, number];
    const pick = () => labels[Math.floor(random() * labels.length)]!;
    const board: Stored[] = Array.from({ length: 5 + Math.floor(random() * 40) }, (_, i) => {
      const kind = Math.floor(random() * 5);
      const id = `s${seed}-${i}`;
      if (kind === 0) return box(id, ...at(), random() < 0.8 ? pick() : undefined);
      if (kind === 1) return circle(id, ...at(), pick());
      if (kind === 2) return words(id, ...at(), pick());
      if (kind === 3) return line(id, "arrow", at(), at());
      return line(id, "line", at(), at(), at());
    });
    const shuffled = board.map((shape) => ({ shape, at: random() })).sort((a, b) => a.at - b.at).map(({ shape }) => shape);
    assert.deepEqual(read(shuffled), read(board), `seed ${seed}`);
    assert.deepEqual(read([...board].reverse()), read(board), `seed ${seed}, reversed`);
  }
});

test("chunksOf: a key changes with the board's name, the shapes and the words, and with nothing else", () => {
  const key = (shapes: Stored[], title = "Board") => read(shapes, title)[0]!.key;
  const base = key([box("a", 0, 0, "Rate limiter")]);
  assert.equal(base, createHash("sha256").update(JSON.stringify([CHUNKER, "Board", ["a"], "Rate limiter"])).digest("hex"));
  assert.notEqual(key([box("a", 0, 0, "Rate limiter")], "Renamed"), base);
  assert.notEqual(key([box("a", 0, 0, "Rate limiters")]), base);
  assert.notEqual(key([box("b", 0, 0, "Rate limiter")]), base);
  // moved, resized, recoloured or with a wordless neighbour: the same piece
  assert.equal(key([box("a", 500, -40, "Rate limiter", 300, 90)]), base);
  assert.equal(key([{ ...box("a", 0, 0, "Rate limiter"), data: { x: 0, y: 0, width: 120, height: 60, color: "blue", label: "Rate limiter", fill: "solid" } }]), base);
  assert.equal(key([box("a", 0, 0, "Rate limiter"), box("z", 130, 0), line("y", "arrow", [120, 30], [400, 30])]), base);
  // two pieces that read the same are still two
  const twins = read([box("a", 0, 0, "Same"), box("b", 5000, 0, "Same")]);
  assert.equal(new Set(twins.map((p) => p.key)).size, 2);
});

test("chunksOf: data it can't read is skipped, never an error", () => {
  const bad = [
    box("nan", NaN, 0, "Not a number"),
    box("huge", 1e300, 0, "Too far"),
    box("infinite", 0, Infinity, "Endless"),
    { id: "missing", type: "rect", data: { x: 0, y: 0, color: "ink", label: "No size" } },
    { id: "null", type: "rect", data: null },
    { id: "string", type: "rect", data: "a box" },
    { id: "label", type: "rect", data: { x: 0, y: 0, width: 10, height: 10, label: { not: "words" } } },
    { id: "font", type: "text", data: { x: 0, y: 0, text: "No font size" } },
    { id: "blank", type: "text", data: { x: 0, y: 0, text: "  \n ", fontSize: 20 } },
    { id: "points", type: "arrow", data: { points: "none" } },
    { id: "point", type: "arrow", data: { points: [{ x: 0, y: 0 }] } },
    { id: "holes", type: "line", data: { points: [null, 4, { x: "0", y: 0 }, { x: 0, y: 0 }] } },
    { id: "unknown", type: "hexagon", data: { x: 0, y: 0, width: 10, height: 10, label: "New shape" } },
    { id: 7 as unknown as string, type: "rect", data: { x: 0, y: 0, width: 10, height: 10, label: "Numbered" } },
  ] as Stored[];
  assert.deepEqual(read(bad), []);
  assert.deepEqual(texts(read([...bad, box("good", 0, 0, "Readable"), box("turned", 300, 200, "Drawn backwards", -120, -60)])), ["Readable", "Drawn backwards"]);
  assert.deepEqual(read([]), []);
});

test("chunksOf: a full board is read quickly, however it's laid out", () => {
  const timed = (name: string, shapes: Stored[], limit: number) => {
    const started = performance.now();
    const pieces = read(shapes);
    const took = performance.now() - started;
    assert.ok(took < limit, `${name}: ${took.toFixed(0)}ms for ${shapes.length} shapes`);
    return pieces;
  };
  // 4,000 little diagrams: two boxes, an arrow between them, words beside it, a stray line
  const diagrams = Array.from({ length: 4000 }, (_, i) => {
    const [x, y] = [(i % 80) * 500, Math.floor(i / 80) * 300];
    return [box(`${i}a`, x, y, `Step ${i}`), box(`${i}b`, x + 250, y, `Result ${i}`), line(`${i}c`, "arrow", [x + 120, y + 30], [x + 250, y + 30]), words(`${i}d`, x + 170, y, "ok"), line(`${i}e`, "line", [x, y + 100], [x + 370, y + 100])];
  }).flat();
  assert.equal(timed("diagrams", diagrams, 1000).length, MAX_PIECES);
  // everything piled on one spot, and every line crossing the whole board
  const pile = Array.from({ length: 20_000 }, (_, i) => box(`p${i}`, i % 7, i % 5, `Note ${i}`));
  assert.ok(timed("pile", pile, 1000).length > 0);
  const random = seeded(3);
  const web = Array.from({ length: 20_000 }, (_, i) =>
    line(`l${i}`, "line", ...Array.from({ length: 30 }, () => [Math.floor(random() * 40_000), Math.floor(random() * 40_000)] as [number, number])),
  );
  assert.deepEqual(timed("web", [...web, box("only", 0, 0, "Only words")], 2000).map((p) => p.text), ["Only words"]);
});
