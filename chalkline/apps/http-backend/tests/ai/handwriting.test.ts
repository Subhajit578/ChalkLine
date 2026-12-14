import { test } from "node:test";
import assert from "node:assert/strict";
import { AiHandwritingSchema, MAX_HANDWRITING_NOTES, MAX_NOTE_IMAGE } from "@repo/common/types";
import { ClientMessageSchema, MAX_TEXT_LENGTH } from "@repo/common/protocol";
import { isGeneratedBy, mintGeneration } from "@repo/backend-common/generation";
import { HANDWRITING_TOOLS, handwritingPrompt, MAX_NOTE_SIZE, MIN_NOTE_SIZE, readNotes, toTexts } from "../../src/ai/handwriting";
import { FONT } from "../../src/ai/drawTools";
import { createLLM, validateToolCalls } from "../../src/ai/llm";
import { HANDWRITING_SYSTEM } from "../../src/ai/prompts";
import type { Fetch } from "../../src/ai/providers";
import openaiReplies from "./fixtures/openai.json";
import anthropicReplies from "./fixtures/anthropic.json";
import geminiReplies from "./fixtures/gemini.json";

const box = { x: 0, y: 0, width: 200, height: 60 };
const note = (over: object = {}) => ({ image: "AAAA", box, color: "blue", ...over });
const body = (notes: unknown[]) => ({ roomId: "12", notes });
/** What the route would answer a body it refuses. */
const refused = (notes: unknown[]) => {
  const parsed = AiHandwritingSchema.safeParse(body(notes));
  return parsed.success ? null : parsed.error.issues[0]!.message;
};

test("the request: one to eight notes, each a bounded base64 picture, a box and a colour", () => {
  assert.equal(refused([note()]), null);
  assert.equal(refused(Array.from({ length: MAX_HANDWRITING_NOTES }, () => note())), null);
  assert.equal(refused([]), "Select some handwriting first");
  assert.equal(refused(Array.from({ length: MAX_HANDWRITING_NOTES + 1 }, () => note())), "At most 8 notes at a time");
  assert.equal(refused([note({ image: "not base64!" })]), "That picture isn't base64");
  assert.equal(refused([note({ image: "A".repeat(MAX_NOTE_IMAGE + 1) })]), "That handwriting is too detailed to read at once - select less of it");
  assert.equal(refused([note({ image: "A".repeat(MAX_NOTE_IMAGE) })]), null);
  assert.ok(refused([note({ box: { ...box, width: 0 } })]));
  assert.ok(refused([note({ color: "x".repeat(41) })]));
  // a stroke saved before colours were named has none: its text is ink
  assert.equal(AiHandwritingSchema.parse(body([{ image: "AAAA", box }])).notes[0]!.color, "ink");
  // eight pictures of the largest size fit the 3 MB the route takes
  const full = JSON.stringify(body(Array.from({ length: MAX_HANDWRITING_NOTES }, () => note({ image: "A".repeat(MAX_NOTE_IMAGE) }))));
  assert.ok(full.length < 3 * 1024 * 1024, `${full.length} bytes`);
});

const write = (ref: string, text: string) => ({ name: "write_text", args: { ref, text } });

test("answers reach notes by their number: none outside the range, the first for a picture, and empty means no words", () => {
  const texts = readNotes(
    [
      write("2", " Buy milk \r\n  eggs  \n\n"),
      write("0", "before the first"),
      write("4", "past the last"),
      write("2", "a second answer for the same picture"),
      write("[3]", "third"),
      write("1", "   "),
      write("1", "too late: the first answer said there were no words"),
      write("x", "no number"),
      { name: "something_else", args: { ref: "1", text: "not this tool" } },
    ],
    3
  );
  assert.deepEqual(texts, [undefined, "Buy milk\n  eggs", "third"]);
  assert.deepEqual(readNotes([], 2), [undefined, undefined]);
  // longer than a text shape may be: dropped, as Fix spelling drops it
  assert.deepEqual(readNotes([write("1", "x".repeat(MAX_TEXT_LENGTH + 1)), write("2", "x".repeat(MAX_TEXT_LENGTH))], 2), [undefined, "x".repeat(MAX_TEXT_LENGTH)]);
});

const place = (height: number, over: object = {}) => ({ box: { x: 10.4, y: 20.6, width: 300, height }, color: "blue", ...over });

test("the text is as tall as the handwriting was: the note's height shared between the lines read, from 12 to 72", () => {
  const size = (height: number, text: string) => toTexts([place(height)], [text]).shapes[0]!.data.fontSize;
  assert.equal(size(50, "one line"), 40);
  assert.equal(size(150, "three\nlines\nhere"), 40);
  assert.equal(size(31, "rounded"), 25);
  assert.equal(size(4, "a dot of a note"), MIN_NOTE_SIZE);
  assert.equal(size(15, "exactly twelve"), 12);
  assert.equal(size(90, "exactly seventy-two"), 72);
  assert.equal(size(900, "a wall"), MAX_NOTE_SIZE);
});

test("notes that were read become text at their corners, which the socket takes with their ticket as ChalkLine AI's", () => {
  const notes = [place(50), place(50, { box: { x: 400, y: 0, width: 100, height: 40 } }), place(100, { box: { x: -80.5, y: 300.5, width: 100, height: 100 }, color: "ink" })];
  const { shapes, read } = toTexts(notes, ["First", undefined, "Third\nnote"]);
  assert.deepEqual(read, [0, 2]);
  assert.deepEqual(shapes, [
    { type: "text", data: { x: 10, y: 21, text: "First", fontSize: 40, fontFamily: FONT, color: "blue" } },
    { type: "text", data: { x: -80, y: 301, text: "Third\nnote", fontSize: 40, fontFamily: FONT, color: "ink" } },
  ]);
  const owner = "00000000-0000-4000-8000-000000000001";
  const longest = toTexts([place(50)], ["x".repeat(MAX_TEXT_LENGTH)]).shapes;
  for (const made of [shapes, longest]) {
    const { ids, ticket } = mintGeneration({ owner, roomId: "999999999", shapes: made });
    made.forEach((shape, i) => {
      assert.ok(ClientMessageSchema.safeParse({ type: "shape", roomId: "999999999", id: ids[i], shape, ticket }).success);
      // moved by the browser's rounding or not, it is still the shape the ticket was minted for
      assert.ok(isGeneratedBy(ticket, { owner, roomId: "999999999", shapeId: ids[i]!, shape: { ...shape, data: { ...shape.data, x: 5 } } }));
    });
  }
  // nothing read is nothing made
  assert.deepEqual(toTexts(notes, [undefined, undefined, undefined]), { shapes: [], read: [] });
});

test("the model is told how many pictures there are, since their order is its only way to name one", () => {
  assert.equal(handwritingPrompt(1), "There is 1 picture. Copy out what is written in it.");
  assert.equal(handwritingPrompt(3), "There are 3 pictures, numbered 1 to 3 in the order given. Copy out what is written in each.");
});

const picture = (base64: string) => ({ mediaType: "image/jpeg", base64, detail: "high" as const });

test("the mock reads every picture, and given three or more finds no words in the last", async () => {
  const read = async (model: string, count: number) => {
    const request = { system: HANDWRITING_SYSTEM, prompt: handwritingPrompt(count), images: Array.from({ length: count }, () => picture("AAAA")), tools: HANDWRITING_TOOLS, maxTokens: 100 };
    const answer = await createLLM({ provider: "mock", model, apiKey: "" }).generate(request);
    return { texts: readNotes(validateToolCalls(HANDWRITING_TOOLS, answer.toolCalls).valid, count), said: answer.text };
  };
  assert.deepEqual((await read("mock-large", 1)).texts, ["Mock note 1"]);
  assert.deepEqual((await read("mock-large", 2)).texts, ["Mock note 1", "Mock note 2"]);
  assert.deepEqual((await read("mock-large", 3)).texts, ["Mock note 1", "Mock note 2", undefined]);
  // a model that ignores tools reads nothing, and its own words are what the route answers with
  assert.deepEqual(await read("mock-small", 2), { texts: [undefined, undefined], said: "red" });
});

// each provider's dialect for several pictures: what the request body looks like, with the pictures in the order given
const REPLIES = { openai: openaiReplies.text, anthropic: anthropicReplies.text, gemini: geminiReplies.text } as const;
const SENT = ["Zmlyc3Q=", "c2Vjb25k", "dGhpcmQ="];
const EXPECTED: Record<keyof typeof REPLIES, (body: any) => unknown> = {
  openai: (body) => {
    assert.deepEqual(body.messages[1].content, [
      { type: "text", text: handwritingPrompt(3) },
      ...SENT.map((data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}`, detail: "high" } })),
    ]);
    return body.tools[0].function.name;
  },
  anthropic: (body) => {
    assert.deepEqual(body.messages[0].content, [
      ...SENT.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
      { type: "text", text: handwritingPrompt(3) },
    ]);
    return body.tools[0].name;
  },
  gemini: (body) => {
    assert.deepEqual(body.contents[0].parts, [{ text: handwritingPrompt(3) }, ...SENT.map((data) => ({ inlineData: { mimeType: "image/jpeg", data } }))]);
    return body.tools[0].functionDeclarations[0].name;
  },
};

for (const provider of ["openai", "anthropic", "gemini"] as const) {
  test(`${provider}: three pictures go out in the order given, with the one tool`, async () => {
    const bodies: any[] = [];
    const fetch = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(REPLIES[provider]), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as Fetch;
    const request = { system: HANDWRITING_SYSTEM, prompt: handwritingPrompt(3), images: SENT.map(picture), tools: HANDWRITING_TOOLS, maxTokens: 500, finished: () => true };
    await createLLM({ provider, model: "m-1", apiKey: "sk-secret-test-key-1234567890", fetch }).generate(request);
    assert.equal(bodies.length, 1);
    assert.equal(EXPECTED[provider](bodies[0]), "write_text");
  });
}
