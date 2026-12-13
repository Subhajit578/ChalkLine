import { test } from "node:test";
import assert from "node:assert/strict";
import { BAND, DEVICES, layoutWireframe, PART_KINDS, type Device, type Leaf, type Part, type Piece, type WireLink, type WireScreen } from "../../../src/ai/layout/wireframe";
import type { Point } from "../../../src/ai/layout/flow";

type Rect = { l: number; r: number; t: number; b: number };
const overlaps = (a: Rect, b: Rect) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
const inside = (a: Rect, b: Rect) => a.l >= b.l && a.r <= b.r && a.t >= b.t && a.b <= b.b;
const rectOf = (x: number, y: number, w: number, h: number): Rect => ({ l: x, r: x + w, t: y, b: y + h });

/** Where a piece is drawn, with text measured as the server estimates it. */
function extent(p: Piece): Rect {
  switch (p.type) {
    case "rect":
      return rectOf(p.data.x, p.data.y, p.data.width, p.data.height);
    case "circle":
      return rectOf(p.data.centerX - p.data.radius, p.data.centerY - p.data.radius, 2 * p.data.radius, 2 * p.data.radius);
    case "text": {
      const lines = p.data.text.split("\n");
      return rectOf(p.data.x, p.data.y, Math.max(...lines.map((l) => l.length)) * p.data.fontSize * 0.55, lines.length * p.data.fontSize * 1.25);
    }
  }
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const distance = (p: Point, points: Point[]) => Math.min(...points.slice(1).map((q, i) => distanceToSegment(p, points[i]!, q)));

/** A small seeded generator, so a failing wireframe can be replayed. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const WORDS = ["Sign", "in", "account", "settings", "notifications", "a", "team", "photo", "WWWWWW", "internationalisation", "to", "😀"];

function randomWireframe(next: () => number): { device: Device; screens: WireScreen[]; links: WireLink[] } {
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
  const say = (most: number) => Array.from({ length: 1 + Math.floor(next() * most) }, () => pick(WORDS)).join(" ");
  const leaf = (): Leaf => {
    const kind = pick(PART_KINDS);
    const items = kind === "list" ? 1 + Math.floor(next() * 8) : kind === "tabs" ? 1 + Math.floor(next() * 5) : kind === "card" ? Math.floor(next() * 4) : 0;
    return { kind, text: kind === "divider" ? "" : say(kind === "text" ? 30 : 6), items: Array.from({ length: items }, () => say(4)), primary: next() < 0.3 };
  };
  const device: Device = next() < 0.5 ? "phone" : "desktop";
  const screens = Array.from({ length: 1 + Math.floor(next() * 4) }, (): WireScreen => ({
    title: say(4),
    ...(next() < 0.6 && { header: say(3) }),
    nav: Array.from({ length: next() < 0.5 ? 0 : 1 + Math.floor(next() * (device === "phone" ? 5 : 8)) }, () => say(2)),
    body: Array.from({ length: Math.floor(next() * 12) }, (): Part => (next() < 0.15 ? { kind: "row", parts: Array.from({ length: 2 + Math.floor(next() * 3) }, leaf) } : leaf())),
  }));
  const links: WireLink[] = [];
  const seen = new Set<string>();
  for (let k = Math.floor(next() * 6); k > 0 && screens.length > 1; k--) {
    const [from, to] = [Math.floor(next() * screens.length), Math.floor(next() * screens.length)];
    if (from === to || seen.has(`${from}>${to}`)) continue;
    seen.add(`${from}>${to}`);
    links.push({ from, to, ...(next() < 0.8 && { label: say(3) }) });
  }
  return { device, screens, links };
}

test("on random wireframes: everything inside its frame, boxes nested or apart and never wordless, texts clear of each other, links frame to frame with their own words", () => {
  for (let seed = 1; seed <= 150; seed++) {
    const { device, screens, links } = randomWireframe(random(seed));
    const out = layoutWireframe(device, screens, links);
    const why = `seed ${seed} (${device})`;
    const frames = out.frames.map((f) => rectOf(f.x, f.y, f.width, f.height));
    frames.forEach((f, i) => {
      assert.equal(f.r - f.l, DEVICES[device].width, `${why}: frame ${i} is a ${device}'s width`);
      assert.ok(f.b - f.t >= DEVICES[device].minHeight, `${why}: frame ${i} is at least a ${device}'s height`);
      if (i > 0) assert.ok(f.l >= frames[i - 1]!.r + 100, `${why}: frame ${i} is right of the one before, with a gap`);
    });
    out.screens.forEach((pieces, i) => {
      const frame = frames[i]!;
      assert.deepEqual(extent(pieces[0]!), frame, `${why}: screen ${i} starts with its frame`);
      const rest = pieces.slice(1);
      const name = `${why}: screen ${i}`;
      rest.forEach((p, k) => {
        const e = extent(p);
        assert.ok(inside(e, frame), `${name}: ${p.type} ${JSON.stringify(p.data)} is inside its frame`);
        if (k > 0) assert.ok(e.t >= BAND, `${name}: ${JSON.stringify(p.data)} is below the title band`);
      });
      const rects = rest.filter((p) => p.type === "rect" || p.type === "circle").map(extent);
      rects.forEach((a, m) =>
        rects.slice(0, m).forEach((b) => assert.ok(!overlaps(a, b) || inside(a, b) || inside(b, a), `${name}: boxes ${JSON.stringify(a)} and ${JSON.stringify(b)} nest or keep apart`))
      );
      const texts = rest.filter((p) => p.type === "text").map(extent);
      // the board reader names a box by its words, so none is without them
      for (const p of pieces) {
        if (p.type === "text" || p.data.label) continue;
        assert.ok(texts.some((t) => inside(t, extent(p))), `${name}: ${p.type} ${JSON.stringify(p.data)} has words in or on it`);
      }
      texts.forEach((a, m) => {
        texts.slice(0, m).forEach((b) => assert.ok(!overlaps(a, b), `${name}: texts ${JSON.stringify(a)} and ${JSON.stringify(b)} don't overlap`));
        // words sit inside a box or clear of every box
        for (const r of rects) assert.ok(!overlaps(a, r) || inside(a, r), `${name}: text ${JSON.stringify(a)} is in box ${JSON.stringify(r)} or clear of it`);
      });
    });
    out.links.forEach(({ points, words }, k) => {
      const { from, to } = links[k]!;
      const name = `${why}: link ${from}→${to} ${JSON.stringify(points)}`;
      for (let j = 0; j + 1 < points.length; j++) assert.ok(points[j]!.x === points[j + 1]!.x || points[j]!.y === points[j + 1]!.y, `${name} turns at right angles`);
      // it starts and ends 6px outside its frames' outlines, and passes through no frame
      const outside = (p: Point, f: Rect) => Math.max(f.l - p.x, p.x - f.r, f.t - p.y, p.y - f.b);
      assert.equal(outside(points[0]!, frames[from]!), 6, `${name} leaves its frame`);
      assert.equal(outside(points.at(-1)!, frames[to]!), 6, `${name} reaches its frame`);
      for (const f of frames) {
        for (let j = 0; j + 1 < points.length; j++) {
          const [a, b] = [points[j]!, points[j + 1]!];
          const seg = { l: Math.min(a.x, b.x), r: Math.max(a.x, b.x) + 0.5, t: Math.min(a.y, b.y), b: Math.max(a.y, b.y) + 0.5 };
          assert.ok(!overlaps(seg, f), `${name} runs through no frame`);
        }
      }
      if (!words) return;
      const own = distance(words, points);
      assert.ok(own <= 25, `${name}: its words are beside it (${own})`);
      out.links.forEach((other, m) => {
        if (m !== k) assert.ok(distance(words, other.points) > own, `${name}: its words are nearer it than link ${m}`);
      });
      const box = { l: words.x - 1, r: words.x + 1, t: words.y - 12, b: words.y + 12 };
      for (const f of frames) assert.ok(!overlaps(box, f), `${name}: its words are outside every frame`);
    });
  }
});

test("a phone's tab bar runs along its frame's bottom; a desktop's sidebar down its left, with the body beside it", () => {
  const screen: WireScreen = { title: "Home", nav: ["Home", "Search"], body: [{ kind: "button", text: "Go", items: [], primary: true }] };
  const phone = layoutWireframe("phone", [screen], []);
  const bar = phone.screens[0]!.filter((p) => p.type === "rect").map(extent).at(-1)!;
  assert.deepEqual([bar.l, bar.r, bar.b], [8, 352, phone.frames[0]!.height - 8]);
  const desktop = layoutWireframe("desktop", [screen], []);
  const rects = desktop.screens[0]!.filter((p) => p.type === "rect").map(extent);
  const sidebar = rects.at(-1)!;
  const button = rects.find((r) => r.r - r.l < 300 && r.t > BAND)!;
  assert.ok(sidebar.l === 8 && sidebar.r === 208 && button.l >= sidebar.r + 20, JSON.stringify(rects));
  // a desktop button is as wide as its words need, a phone's the full width
  assert.ok(button.r - button.l === 120);
  assert.equal(extent(phone.screens[0]!.find((p) => p.type === "rect" && p.data.label === "Go")!).r - 16, 360 - 32);
});
