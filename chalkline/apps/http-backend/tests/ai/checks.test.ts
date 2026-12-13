import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BoardDigestSchema, type BoardDigest } from "@repo/common/types";
import { checksOf } from "../../src/ai/checks";

type Node = BoardDigest["nodes"][number];
const box = (ref: string, name: string, shape: Node["shape"] = "box", parent?: string): Node => ({ ref, name, shape, ...(parent && { parent }) });
const arrow = (from: string, to: string, label?: string) => ({ from, to, directed: true, ...(label && { label }) });
const board = (nodes: Node[], links: BoardDigest["links"]): BoardDigest => ({ nodes, links, sequences: [], loose: [], words: [], left: { freehand: 0, cut: 0 } });

// the mock's login flow: a start, a decision with Yes and No, an end
const flow = () =>
  board(
    [box("n1", "Start", "circle"), box("n2", "Enter password", "parallelogram"), box("n3", "Valid?", "diamond"), box("n4", "Signed in"), box("n5", "End", "circle")],
    [arrow("n1", "n2"), arrow("n2", "n3"), arrow("n3", "n4", "Yes"), arrow("n3", "n2", "No"), arrow("n4", "n5")]
  );

test("a clean flow raises nothing", () => {
  assert.deepEqual(checksOf(flow()), []);
});

test("the web app's board of one of everything: nothing about what's marked, and unmarked only Done's arrow to nothing", () => {
  const fixture = BoardDigestSchema.parse(JSON.parse(readFileSync(join(process.cwd(), "../web/tests/draw/fixtures/digest.json"), "utf8")));
  assert.deepEqual(checksOf(fixture), []);
  // the checkout flow beside the login flow is a diagram of its own, not steps the login's start can't reach
  const unmarked = JSON.parse(JSON.stringify(fixture), (key, value) => (key === "focus" ? undefined : value));
  assert.deepEqual(checksOf(unmarked), ["An arrow from n9 points at nothing."]);
});

test("an arrow from a box to nothing is raised; a line, or an arrow in from nothing, isn't", () => {
  const d = flow();
  d.loose = [{ from: "n4", directed: true }, { from: "n2", directed: false }, { to: "n1", directed: true }];
  assert.deepEqual(checksOf(d), ["An arrow from n4 points at nothing."]);
});

test("boxes joined to nothing are raised in one line, but not a group or what's inside one, nor on a board with no links", () => {
  const d = flow();
  d.nodes.push(box("n6", "Cache"), box("n7", "Queue"), box("n8", "Services"), box("n9", "Auth", "box", "n8"), box("n10", "Token", "box", "n8"));
  d.links.push(arrow("n4", "n9"));
  assert.deepEqual(checksOf(d), ["n6 and n7 aren't connected to anything."]);
  assert.deepEqual(checksOf(board([box("n1", "Idea"), box("n2", "Another")], [])), []);
  const many = flow();
  many.nodes.push(...Array.from({ length: 15 }, (_, i) => box(`n${i + 6}`, `Box ${i}`)));
  assert.deepEqual(checksOf(many), ["n6, n7, n8, n9, n10, n11, n12, n13, n14, n15, n16 and 4 more aren't connected to anything."]);
});

test("a decision with one way out, none, or an unlabelled branch is raised; one joined by a plain line isn't", () => {
  const one = flow();
  one.links = one.links.filter((l) => l.label !== "No");
  assert.deepEqual(checksOf(one), ["Decision n3 has only one way out."]);
  const unlabelled = flow();
  unlabelled.links = unlabelled.links.map((l) => (l.label === "No" ? arrow("n3", "n2") : l));
  assert.deepEqual(checksOf(unlabelled), ["Decision n3 has an unlabelled branch."]);
  const none = flow();
  none.links = none.links.filter((l) => l.from !== "n3");
  assert.deepEqual(checksOf(none), ["Decision n3 has no way out."]);
  const line = flow();
  line.links = line.links.map((l) => (l.label === "No" ? { from: "n3", to: "n2", directed: false } : l));
  assert.deepEqual(checksOf(line), []);
});

test("boxes with the same words are raised, by ref", () => {
  const d = flow();
  d.nodes[3] = box("n4", "Start");
  assert.deepEqual(checksOf(d), ["n1 and n4 have the same words."]);
});

test("steps on the start's diagram it can't reach are raised; a group the flow enters brings its boxes; no start, no check", () => {
  const d = flow();
  d.nodes.push(box("n6", "Refund"), box("n7", "Notify"), box("n8", "Billing"), box("n9", "Invoice", "box", "n8"), box("n10", "Pay", "box", "n8"));
  d.links.push(arrow("n6", "n7"), arrow("n7", "n5"), arrow("n4", "n8"), arrow("n9", "n10"));
  assert.deepEqual(checksOf(d), ["n6 and n7 can't be reached from the start, n1."]);
  assert.deepEqual(checksOf({ ...d, nodes: d.nodes.map((n) => (n.ref === "n1" ? box("n1", "Start") : n)) }), []);
  const two = { ...d, nodes: [...d.nodes, box("n11", "Begin again", "circle")], links: [...d.links, arrow("n11", "n4")] };
  assert.deepEqual(checksOf(two), ["n6 and n7 can't be reached from any start."]);
});

test("with something marked, only what's about the marked boxes is raised", () => {
  const d = flow();
  d.links = d.links.filter((l) => l.label !== "No");
  d.nodes.push(box("n6", "Cache"));
  d.loose = [{ from: "n4", directed: true }];
  assert.deepEqual(checksOf(d), ["An arrow from n4 points at nothing.", "n6 isn't connected to anything.", "Decision n3 has only one way out."]);
  d.nodes[2] = { ...d.nodes[2]!, focus: true };
  assert.deepEqual(checksOf(d), ["Decision n3 has only one way out."]);
  d.nodes[2] = box("n3", "Valid?", "diamond");
  d.words = [{ text: "Remember tax", focus: true }];
  assert.deepEqual(checksOf(d), []);
});

test("with part of the board cut, only arrows to nothing and repeated words are raised", () => {
  const d = flow();
  d.links = d.links.filter((l) => l.label !== "No");
  d.nodes.push(box("n6", "Start"));
  d.loose = [{ from: "n4", directed: true }];
  d.left.cut = 1;
  assert.deepEqual(checksOf(d), ["An arrow from n4 points at nothing.", "n1 and n6 have the same words."]);
});

test("an image is no step: never alone, repeated or stranded", () => {
  const d = flow();
  d.nodes.push(box("n6", "Logo", "image"), box("n7", "Logo", "image"), box("n8", "", "image"));
  d.links.push(arrow("n6", "n2"));
  assert.deepEqual(checksOf(d), []);
});

test("at most 20 lines, however much is wrong", () => {
  const d = flow();
  d.loose = Array.from({ length: 30 }, () => ({ from: "n4", directed: true }));
  assert.equal(checksOf(d).length, 20);
});
