import { test } from "node:test";
import assert from "node:assert/strict";
import { CHUNKER } from "../../src/search/chunks";
import { REFRESH_ROOMS, REFRESH_SHAPES, nameOf, planRefresh, printOf, type Counts } from "../../src/search/refresh";

const counts: Counts = { n: 12, created: new Date("2026-12-01T10:00:00Z"), edited: new Date("2026-12-02T10:00:00Z"), described: 1 };

test("printOf: changes with the name, the shapes, the newest change and the descriptions, and with the reader's version", () => {
  const base = printOf("Roadmap", counts);
  assert.equal(base, printOf("Roadmap", { ...counts }));
  assert.notEqual(printOf("Roadmap 2", counts), base);
  assert.notEqual(printOf("Roadmap", { ...counts, n: 11 }), base);
  assert.notEqual(printOf("Roadmap", { ...counts, created: new Date("2026-12-01T10:00:01Z") }), base);
  assert.notEqual(printOf("Roadmap", { ...counts, edited: new Date("2026-12-02T10:00:00.001Z") }), base);
  assert.notEqual(printOf("Roadmap", { ...counts, edited: null }), base);
  assert.notEqual(printOf("Roadmap", { ...counts, described: 2 }), base);
  assert.equal(JSON.parse(base)[0], CHUNKER);
  // nothing a name holds can pass for another part
  assert.notEqual(printOf('a",5', undefined), printOf("a", { n: 5, created: null, edited: null, described: 0 }));
});

test("printOf: a board with nothing on it has a print too, so emptying a board shows", () => {
  assert.equal(typeof printOf("Empty"), "string");
  assert.equal(printOf("Empty"), printOf("Empty", undefined));
  assert.notEqual(printOf("Empty"), printOf("Empty", counts));
});

test("nameOf: a stand-in name isn't read", () => {
  assert.equal(nameOf({ slug: "Untitled board 7f3a", autoTitle: true }), "");
  assert.equal(nameOf({ slug: "Roadmap", autoTitle: false }), "Roadmap");
});

test("planRefresh: the most recently changed boards first, within the limits", () => {
  const board = (id: number, changed: number, n = 10) => ({ id, changed, n });
  assert.deepEqual(planRefresh([]), { now: [], later: [] });
  assert.deepEqual(planRefresh([board(1, 100), board(2, 300), board(3, 200)]).now.map((b) => b.id), [2, 3, 1]);

  const many = Array.from({ length: REFRESH_ROOMS + 5 }, (_, i) => board(i, i));
  const byCount = planRefresh(many);
  assert.equal(byCount.now.length, REFRESH_ROOMS);
  assert.deepEqual(byCount.later.map((b) => b.id), [4, 3, 2, 1, 0]);

  // the first always goes, however big; then only what still fits
  const big = planRefresh([board(1, 300, REFRESH_SHAPES * 2), board(2, 200, 1), board(3, 100, 1)]);
  assert.deepEqual([big.now.map((b) => b.id), big.later.map((b) => b.id)], [[1], [2, 3]]);
  // one that doesn't fit waits, and smaller ones behind it still go
  const mixed = planRefresh([board(1, 400, 6000), board(2, 300, 6000), board(3, 200, 3000), board(4, 100, 1000), board(5, 50, 1)]);
  assert.deepEqual([mixed.now.map((b) => b.id), mixed.later.map((b) => b.id)], [[1, 3, 4], [2, 5]]);
  assert.ok(mixed.now.reduce((n, b) => n + b.n, 0) <= REFRESH_SHAPES);
  // boards that changed at the same moment come in one order every time
  assert.deepEqual(planRefresh([board(1, 5), board(3, 5), board(2, 5)]).now.map((b) => b.id), [3, 2, 1]);
});
