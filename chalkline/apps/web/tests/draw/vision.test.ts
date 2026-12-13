import { test } from "node:test";
import assert from "node:assert/strict";
import { VISION_EDGE, VISION_TILES, visionSize } from "../../draw/vision.ts";

const fits = (w: number, h: number) => Math.max(w, h) <= VISION_EDGE && Math.ceil(w / 28) * Math.ceil(h / 28) <= VISION_TILES;

test("Claude's own example: 1920×1080 is read whole at 1456×819", () => {
  assert.deepEqual(visionSize(1920, 1080), { width: 1456, height: 819 });
  assert.deepEqual(visionSize(1080, 1920), { width: 819, height: 1456 });
});

test("on random sizes: within both limits, never larger, the same shape, and kept as it is when it already fits", () => {
  let seed = 7;
  const next = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = 0; i < 2000; i++) {
    const [w, h] = [1 + Math.floor(next() * 6000), 1 + Math.floor(next() * (next() < 0.2 ? 60 : 6000))];
    const out = visionSize(w, h);
    const why = `${w}×${h} became ${out.width}×${out.height}`;
    assert.ok(fits(out.width, out.height), `${why}: past a limit`);
    assert.ok(out.width <= w && out.height <= h && out.width >= 1 && out.height >= 1, `${why}: grew or vanished`);
    const [long, short, wantLong, wantShort] = w >= h ? [out.width, out.height, w, h] : [out.height, out.width, h, w];
    assert.ok(short === 1 || Math.abs(short - (long * wantShort) / wantLong) <= 0.5, `${why}: changed shape`);
    if (fits(w, h)) assert.deepEqual(out, { width: w, height: h }, `${why}: shrunk though it fit`);
  }
});
