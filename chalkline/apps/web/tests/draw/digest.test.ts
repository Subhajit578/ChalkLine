import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { diagramOf, type Diagram, type DiagramNode } from "../../draw/diagram.ts";
import { DIGEST_CHARS, DIGEST_NODES, DIGEST_TEXT, digestOf } from "../../draw/digest.ts";
import { boxOf, flow, image, mixed, text } from "./board.ts";

const empty = (): Diagram => ({ nodes: [], links: [], sequences: [], loose: [], words: [], other: { freehand: 0 } });
const node = (i: number, name = `Step ${i}`, parent: string | null = null): DiagramNode => ({ id: `id${i}`, ref: `n${i}`, name, shape: "box", parent, x: 0, y: 0 });

test("a flowchart's digest names its boxes by ref and shape, never by shape id", () => {
  const d = digestOf(diagramOf(flow(), boxOf));
  assert.deepEqual(d.nodes[2], { ref: "n3", name: "Valid?", shape: "diamond" });
  assert.deepEqual(d.links[2], { from: "n3", to: "n4", label: "Yes", directed: true });
  const json = JSON.stringify(d);
  for (const { id } of flow()) assert.ok(!json.includes(`"${id}"`), `the shape id ${id} leaked into the digest`);
});

test("one of everything: the digest the API's schema is checked against (fixtures/digest.json)", () => {
  const d = digestOf(diagramOf(mixed(), boxOf), new Set(["valid", "note"]));
  const file = new URL("./fixtures/digest.json", import.meta.url);
  // the reading changed on purpose: UPDATE_FIXTURES=1 pnpm test rewrites it, and the API's tests check the new one
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, `${JSON.stringify(d, null, 2)}\n`);
  assert.deepEqual(d, JSON.parse(readFileSync(file, "utf8")));
});

test("an image goes in as a node named by the words on it, with its hash, marked when it's what the question is about", () => {
  const d = digestOf(diagramOf([image("pic", 0, 0, 200, 100), text("cap", 20, 10, "Login")], boxOf), new Set(["pic"]));
  assert.deepEqual(d.nodes, [{ ref: "n1", name: "Login", shape: "image", hash: "ab".repeat(32), focus: true }]);
  assert.deepEqual(d.left, { freehand: 0, cut: 0 });
});

test("what the question is about goes first and is marked, so the cap never cuts it", () => {
  const diagram = { ...empty(), nodes: Array.from({ length: DIGEST_NODES + 10 }, (_, i) => node(i + 1)) };
  const d = digestOf(diagram, new Set([`id${DIGEST_NODES + 10}`]));
  assert.equal(d.nodes.length, DIGEST_NODES);
  assert.deepEqual(d.nodes[0], { ref: `n${DIGEST_NODES + 10}`, name: `Step ${DIGEST_NODES + 10}`, shape: "box", focus: true });
  assert.equal(d.left.cut, 10);
});

test("a line in focus marks the boxes at its ends, a loose one the end it has", () => {
  const diagram: Diagram = {
    ...empty(),
    nodes: [node(1, "Cart"), node(2, "Pay"), node(3, "Ship")],
    links: [{ id: "arrow", from: "n1", to: "n2", label: "", directed: true, dashed: false }],
    loose: [{ id: "stray", from: "n3", to: null, label: "", directed: true }],
  };
  const marked = (focus: string[]) => digestOf(diagram, new Set(focus)).nodes.filter((n) => n.focus).map((n) => n.name);
  assert.deepEqual(marked(["arrow"]), ["Cart", "Pay"]);
  assert.deepEqual(marked(["stray"]), ["Ship"]);
  assert.deepEqual(marked([]), []);
});

test("long text is cut by character, so an emoji is never split", () => {
  const d = digestOf({ ...empty(), words: [{ id: "w", text: "😀".repeat(DIGEST_TEXT + 50) }] });
  const chars = Array.from(d.words[0]!.text);
  assert.equal(chars.length, DIGEST_TEXT);
  assert.equal(chars.at(-1), "…");
  assert.ok(chars.slice(0, -1).every((c) => c === "😀"));
});

test("past the character budget the rest is cut and counted, and links to cut boxes go with them", () => {
  const long = "x".repeat(DIGEST_TEXT);
  const count = Math.ceil(DIGEST_CHARS / DIGEST_TEXT) + 5;
  const diagram = {
    ...empty(),
    nodes: Array.from({ length: count }, (_, i) => node(i + 1, long)),
    links: [{ id: "l", from: "n1", to: `n${count}`, label: "", directed: true, dashed: false }],
  };
  const d = digestOf(diagram);
  assert.equal(d.nodes.length, DIGEST_CHARS / DIGEST_TEXT);
  assert.deepEqual([d.links, d.left.cut], [[], count - d.nodes.length + 1]);
});

test("a group that was cut leaves its steps ungrouped", () => {
  const diagram = { ...empty(), nodes: [node(1, "Inside", "n2"), node(2, "x".repeat(DIGEST_TEXT))] };
  const d = digestOf({ ...diagram, nodes: [diagram.nodes[0]!, ...Array.from({ length: DIGEST_NODES }, (_, i) => node(i + 3)), diagram.nodes[1]!] });
  assert.deepEqual(d.nodes[0], { ref: "n1", name: "Inside", shape: "box" });
});
