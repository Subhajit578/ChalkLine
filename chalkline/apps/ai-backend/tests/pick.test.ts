import { test } from "node:test";
import assert from "node:assert/strict";
import { pickOf } from "../src/pick";
import { PICK_SYSTEM, pickPrompt } from "../src/prompts";
import { mockGenerate } from "../src/adapters/mock";

test("the model's word is read whatever its case or the marks around it, and tidy only counts with shapes selected", () => {
  assert.equal(pickOf("draw", false), "draw");
  assert.equal(pickOf("Draw.", false), "draw");
  assert.equal(pickOf("**ASK**\n", true), "ask");
  assert.equal(pickOf("tidy", true), "tidy");
  // with nothing selected, tidy isn't a choice, so a model that says it has said nothing usable
  assert.equal(pickOf("tidy", false), "ask");
});

test("an answer naming no choice, or more than one, is ask, which changes nothing on the board", () => {
  assert.equal(pickOf("", false), "ask");
  assert.equal(pickOf("I'm not sure", false), "ask");
  assert.equal(pickOf("draw or ask", false), "ask");
  assert.equal(pickOf("drawing", false), "ask");
  assert.equal(pickOf("I think you want me to draw", false), "draw");
});

test("the model is told whether tidy is possible, and gets the message quoted, never the board", () => {
  assert.equal(pickPrompt('a "login" flow', false), "No shapes are selected, so it can't be tidy.\nMessage: \"a \\\"login\\\" flow\"");
  assert.ok(pickPrompt("line them up", true).startsWith("Two or more shapes are selected."));
  assert.doesNotMatch(PICK_SYSTEM, /<board>/);
});

test("the mock picks ask for a question, draw for anything else or a question that says draw, and tidy only with shapes selected", () => {
  const pick = (message: string, canTidy = false) => mockGenerate({ system: PICK_SYSTEM, prompt: pickPrompt(message, canTidy), maxTokens: 20 }, "mock-large").text;
  assert.equal(pick("What does this flow do?"), "ask");
  assert.equal(pick("explain the login step"), "ask");
  assert.equal(pick("a login flow"), "draw");
  assert.equal(pick("Can you draw a login flow?"), "draw");
  assert.equal(pick("line them up", true), "tidy");
  assert.equal(pick("line them up"), "draw");
});
