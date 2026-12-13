import { test } from "node:test";
import assert from "node:assert/strict";
import { CreateRoomSchema } from "@repo/common/types";
import { cleanTitle, nextFree, TITLE_TOOLS } from "../../src/ai/titleTool";
import { createLLM, validateToolCalls } from "../../src/ai/llm";
import { TITLE_SYSTEM } from "../../src/ai/prompts";

test("a title loses its quotes, what a board name can't hold, and stray spaces and punctuation", () => {
  assert.equal(cleanTitle('"Checkout flow"'), "Checkout flow");
  assert.equal(cleanTitle("“Login / Sign-up?”"), "Login Sign-up");
  assert.equal(cleanTitle("  Payments\n\tpipeline  "), "Payments pipeline");
  assert.equal(cleanTitle("- Checkout flow."), "Checkout flow");
  assert.equal(cleanTitle("Check\u0000out #1 100%"), "Checkout 1 100");
});

test("a long title is cut after a word, never on punctuation or inside a character", () => {
  assert.equal(cleanTitle("Customer onboarding journey map"), "Customer onboarding");
  assert.equal(cleanTitle("Auth: tokens, sessions and more"), "Auth: tokens");
  assert.equal(cleanTitle("Supercalifragilisticexpialidocious"), "Supercalifragilistic");
  assert.equal(cleanTitle("🚀".repeat(15)), "🚀".repeat(10));
});

test("too little left is no title", () => {
  for (const raw of ['"Hi"', "#?%", "- .", "", "   "]) assert.equal(cleanTitle(raw), null, raw);
});

test("a name that's taken is tried again with a number, the title shortened to make room", () => {
  assert.equal(nextFree("Checkout flow", 1), "Checkout flow");
  assert.equal(nextFree("Checkout flow", 2), "Checkout flow 2");
  assert.equal(nextFree("Customer onboarding", 3), "Customer 3");
  assert.equal(nextFree("Supercalifragilistic", 5), "Supercalifragilist 5");
});

test("whatever the model sends, a cleaned title and its numbered tries are valid board names", () => {
  const raws = ["x".repeat(60), "a b c d e f g h i j k l m n o p", "Ünïcödé façade naïve", "🙂 Emoji 🙂 everywhere 🙂", "a/b\\c?d#e%f", "...Dots..."];
  for (const raw of raws) {
    const title = cleanTitle(raw);
    assert.ok(title, raw);
    for (let attempt = 1; attempt <= 5; attempt++) {
      const name = nextFree(title, attempt);
      assert.ok(CreateRoomSchema.safeParse({ slug: name }).success, `${raw} -> ${name}`);
      assert.equal(name, name.trim());
    }
  }
});

test("asked to name a board, the mock calls set_title", async () => {
  const mock = createLLM({ provider: "mock", model: "mock-large", apiKey: "x" });
  const answer = await mock.generate({ system: TITLE_SYSTEM, prompt: "<board>\n</board>\n\nName this board.", tools: TITLE_TOOLS, maxTokens: 200, finished: () => true });
  assert.deepEqual(validateToolCalls(TITLE_TOOLS, answer.toolCalls).valid, [{ name: "set_title", args: { title: "Mock board" } }]);
});
