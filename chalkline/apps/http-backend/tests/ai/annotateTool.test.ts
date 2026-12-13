import { test } from "node:test";
import assert from "node:assert/strict";
import { ANNOTATE_TOOLS, annotatePrompt, MAX_PARTS, MAX_UNNAMED_PARTS, toParts } from "../../src/ai/annotateTool";
import { annotateShapes } from "../../src/ai/drawTools";
import { createLLM, validateToolCalls } from "../../src/ai/llm";
import { ANNOTATE_SYSTEM } from "../../src/ai/prompts";
import type { Provider } from "../../src/ai/providers";

const annotate = (parts: { label: string; box: number[] }[]) => [{ name: "annotate", args: { parts } }];
const size = { width: 400, height: 300 };

test("boxes in pixels become fractions of the image, corners in order, inside it", () => {
  const parts = toParts(
    annotate([
      { label: "Door", box: [100, 50, 300, 250] },
      { label: "Swapped", box: [300, 250, 100, 50] },
      { label: "Spills over", box: [-50, -20, 500, 900] },
    ]),
    "anthropic",
    size
  );
  assert.deepEqual(parts, [
    { label: "Door", box: [0.25, 50 / 300, 0.75, 250 / 300] },
    { label: "Swapped", box: [0.25, 50 / 300, 0.75, 250 / 300] },
    { label: "Spills over", box: [0, 0, 1, 1] },
  ]);
});

test("Gemini's boxes are [ymin, xmin, ymax, xmax] out of 1000, whatever the image's size", () => {
  const parts = toParts(annotate([{ label: "Sun", box: [100, 600, 300, 900] }]), "gemini", { width: 1456, height: 819 });
  assert.deepEqual(parts, [{ label: "Sun", box: [0.6, 0.1, 0.9, 0.3] }]);
});

test("too small to point at or without words: dropped; long labels cut to five words; eight kept, or six when nothing was named", () => {
  const calls = annotate([
    { label: "Speck", box: [10, 10, 13, 200] },
    { label: "  ", box: [0, 0, 100, 100] },
    { label: " a  very long label with far too many words", box: [0, 0, 100, 100] },
    ...Array.from({ length: 12 }, (_, i) => ({ label: `Part ${i}`, box: [0, 0, 100, 100] })),
  ]);
  const parts = toParts(calls, "openai", size);
  assert.equal(parts.length, 8);
  assert.equal(MAX_PARTS, 8);
  assert.deepEqual(parts.slice(0, 2).map((p) => p.label), ["a very long label with", "Part 0"]);
  assert.deepEqual(toParts(calls, "openai", size, MAX_UNNAMED_PARTS).map((p) => p.label), ["a very long label with", ...Array.from({ length: 5 }, (_, i) => `Part ${i}`)]);
  assert.match(ANNOTATE_SYSTEM, /at most 8\. When they name none, label only the few that matter most: 3 to 6, never more\./);
});

test("each provider is told how to give boxes, and what to label", () => {
  const seen = { width: 1456, height: 819 };
  for (const provider of ["anthropic", "openai", "mock", "openai-compatible"] as Provider[]) {
    assert.match(annotatePrompt(provider, seen, ""), /^The image is 1456×819 pixels\. Give each box as \[x1, y1, x2, y2\]/, provider);
  }
  assert.match(annotatePrompt("gemini", seen, ""), /^Give each box as \[ymin, xmin, ymax, xmax\], each from 0 to 1000/);
  assert.doesNotMatch(annotatePrompt("gemini", seen, ""), /pixels/);
  assert.match(annotatePrompt("gemini", seen, ""), /\n\nLabel the main parts of this image\.$/);
  assert.match(annotatePrompt("gemini", seen, "the wheels"), /\n\nLabel: the wheels$/);
});

test("the mock labels three parts down the picture's diagonal, in the pixels it was told", async () => {
  const llm = createLLM({ provider: "mock", model: "mock-large", apiKey: "" });
  const seen = { width: 300, height: 600 };
  const answer = await llm.generate({ system: ANNOTATE_SYSTEM, prompt: annotatePrompt("mock", seen, ""), tools: ANNOTATE_TOOLS, maxTokens: 100 });
  const parts = toParts(validateToolCalls(ANNOTATE_TOOLS, answer.toolCalls).valid, "mock", seen);
  assert.deepEqual(parts.map((p) => p.box), [[0, 0, 1 / 3, 1 / 3], [1 / 3, 1 / 3, 2 / 3, 2 / 3], [2 / 3, 2 / 3, 1, 1]]);
});

test("the shapes: a red tinted label and a red arrow for each part, in whole pixels, every label one size", () => {
  const shapes = annotateShapes({ x: 100, y: 100, width: 400, height: 300 }, [
    { label: "Top left corner", box: [0, 0, 0.3, 0.3] },
    { label: "Centre", box: [0.4, 0.4, 0.6, 0.6] },
    { label: "Bottom right corner of it", box: [0.7, 0.7, 1, 1] },
  ]);
  assert.deepEqual(shapes.map((s) => s.type), ["rect", "arrow", "rect", "arrow", "rect", "arrow"]);
  assert.ok(shapes.every((s) => s.data.color === "red"));
  const labels = shapes.filter((s) => s.type === "rect").map((s) => s.data);
  assert.ok(labels.every((l) => l.fill === "solid" && l.width === 180 && l.height === labels[0]!.height && typeof l.label === "string"));
  assert.doesNotMatch(JSON.stringify(shapes), /\d\.\d/);
});
