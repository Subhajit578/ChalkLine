import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ANNOTATE_SYSTEM,
  ASK_SYSTEM,
  BRAINSTORM_SYSTEM,
  CRITIQUE_SYSTEM,
  DESCRIBE_SYSTEM,
  DRAW_SYSTEM,
  HANDWRITING_SYSTEM,
  HISTORY_CHARS,
  SPELLING_SYSTEM,
  SUMMARY_SYSTEM,
  TIDY_SYSTEM,
  TITLE_SYSTEM,
  TRANSLATE_SYSTEM,
  askPrompt,
  brainstormPrompt,
  tidyPrompt,
} from "../../src/ai/prompts";
import * as prompts from "../../src/ai/prompts";
import { BOARD_RULE } from "../../src/ai/boardText";
import { DRAW_TOOLS, NOTE_TOOLS } from "../../src/ai/drawTools";
import { ANNOTATE_TOOLS } from "../../src/ai/annotateTool";
import { HANDWRITING_TOOLS } from "../../src/ai/handwriting";
import { TIDY_TOOLS } from "../../src/ai/tidyTools";
import { TITLE_TOOLS } from "../../src/ai/titleTool";
import { WORD_TOOLS } from "../../src/ai/wordTools";
import type { Tool } from "../../src/ai/types";

const pairs: [string, string, Tool[]][] = [
  ["draw", DRAW_SYSTEM, DRAW_TOOLS],
  ["brainstorm", BRAINSTORM_SYSTEM, NOTE_TOOLS],
  ["tidy", TIDY_SYSTEM, TIDY_TOOLS],
  ["title", TITLE_SYSTEM, TITLE_TOOLS],
  ["spelling", SPELLING_SYSTEM, WORD_TOOLS],
  ["translate", TRANSLATE_SYSTEM, WORD_TOOLS],
  ["annotate", ANNOTATE_SYSTEM, ANNOTATE_TOOLS],
  ["handwriting", HANDWRITING_SYSTEM, HANDWRITING_TOOLS],
  // Ask, Summarise and Critique have no tools, so their prompts may name none
  ["ask", ASK_SYSTEM, []],
  ["summary", SUMMARY_SYSTEM, []],
  ["critique", CRITIQUE_SYSTEM, []],
  ["describe", DESCRIBE_SYSTEM, []],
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

test("asking: the board, the chat so far oldest first with each message cut by character, then the question", () => {
  const long = "😀".repeat(HISTORY_CHARS + 5);
  const prompt = askPrompt("<board>\n(The board is empty.)\n</board>", [{ role: "user", text: " What is this? " }, { role: "assistant", text: long }], "And now?");
  assert.equal(
    prompt,
    ["<board>", "(The board is empty.)", "</board>", "", "Earlier in this chat:", "Q: What is this?", `A: ${"😀".repeat(HISTORY_CHARS)}…`, "", "Question: And now?"].join("\n")
  );
});

test("asking with no chat yet leaves the earlier part out, and the board rule ends every system prompt that shows a board", () => {
  assert.equal(askPrompt("<board>\n</board>", [], "Hi"), "<board>\n</board>\n\nQuestion: Hi");
  for (const system of [ASK_SYSTEM, SUMMARY_SYSTEM, CRITIQUE_SYSTEM, TITLE_SYSTEM, SPELLING_SYSTEM, TRANSLATE_SYSTEM, BRAINSTORM_SYSTEM]) {
    assert.ok(system.endsWith(BOARD_RULE));
  }
});

test("every prompt that shows a board names boxes by their words, never by references like n3, but the word tools'", () => {
  // spelling and translating answer with item numbers, and their text is the items' own
  const shown = Object.entries(prompts).filter(([name, system]) => typeof system === "string" && system.endsWith(BOARD_RULE) && name !== "SPELLING_SYSTEM" && name !== "TRANSLATE_SYSTEM");
  assert.ok(shown.length >= 5);
  for (const [name, system] of shown) assert.match(system as string, /references like n3/, name);
  // and boxes with the same words are told apart by place, not by ref
  for (const system of [ASK_SYSTEM, SUMMARY_SYSTEM, CRITIQUE_SYSTEM, BRAINSTORM_SYSTEM]) assert.match(system, /two with the same words/);
});

test("a critique reads what checking the board found, between the board and the request", () => {
  assert.equal(
    askPrompt("<board>\n</board>", [], "Critique this board", ["Decision n3 has only one way out.", "n6 isn't connected to anything."]),
    "<board>\n</board>\n\nFound by checking the board:\n- Decision n3 has only one way out.\n- n6 isn't connected to anything.\n\nQuestion: Critique this board"
  );
});

test("brainstorming: the board, then the topic, or the board itself when there's none; its only tool puts up notes", () => {
  assert.equal(brainstormPrompt("<board>\n</board>", "launch risks"), "<board>\n</board>\n\nBrainstorm: launch risks");
  assert.equal(brainstormPrompt("<board>\n</board>", ""), "<board>\n</board>\n\nBrainstorm ideas about this board.");
  assert.deepEqual(NOTE_TOOLS.map((t) => t.name), ["sticky_notes"]);
});
