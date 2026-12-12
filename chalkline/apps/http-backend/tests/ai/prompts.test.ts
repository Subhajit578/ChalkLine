import { test } from "node:test";
import assert from "node:assert/strict";
import { DRAW_SYSTEM, TIDY_SYSTEM, tidyPrompt } from "../../src/ai/prompts";
import { DRAW_TOOLS } from "../../src/ai/drawTools";
import { TIDY_TOOLS } from "../../src/ai/tidyTools";
import type { Tool } from "../../src/ai/types";

const pairs: [string, string, Tool[]][] = [
  ["draw", DRAW_SYSTEM, DRAW_TOOLS],
  ["tidy", TIDY_SYSTEM, TIDY_TOOLS],
];

for (const [name, system, tools] of pairs) {
  test(`${name}: the system prompt names every tool, and names nothing that is not a tool`, () => {
    const names = tools.map((t) => t.name);
    for (const tool of names) assert.match(system, new RegExp(`\\b${tool}\\b`), `${tool} is missing from the prompt`);
    for (const word of system.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []) {
      assert.ok(names.includes(word), `the prompt mentions ${word}, which is not a ${name} tool`);
    }
  });
}

test("the tidy prompt lists the selection, rounded, and has a default instruction", () => {
  const prompt = tidyPrompt("", [
    { type: "rect", x: 10.4, y: 20.6, width: 160, height: 70.2 },
    { type: "circle", x: -5, y: 0, width: 40, height: 40 },
  ]);
  assert.equal(prompt, "Tidy these shapes up.\n\nSelected shapes:\n1. rect at (10, 21), 160×70\n2. circle at (-5, 0), 40×40");
});
