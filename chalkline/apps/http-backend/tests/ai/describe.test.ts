import { test } from "node:test";
import assert from "node:assert/strict";
import { canDescribe, cleanDescription, describeRequest, descriptionOf, DESCRIPTION_CHARS, wholeSentences } from "../../src/ai/describe";
import { createLLM } from "../../src/ai/llm";
import { DESCRIBE_SYSTEM, DESCRIPTION_WORDS } from "../../src/ai/prompts";
import { ProviderError, type Fetch } from "../../src/ai/providers";
import anthropicReplies from "./fixtures/anthropic.json";
import geminiReplies from "./fixtures/gemini.json";
import openaiReplies from "./fixtures/openai.json";

test("a description is one line, without the quotes it came wrapped in", () => {
  assert.equal(cleanDescription('  "A login form\nwith an   email field."  '), "A login form with an email field.");
  assert.equal(cleanDescription("“‘A bar chart.’”"), "A bar chart.");
  // quotes that belong to the text stay
  assert.equal(cleanDescription('"Sale" on a shop sign saying "50% off"'), '"Sale" on a shop sign saying "50% off"');
  assert.equal(cleanDescription("   "), "");
});

test("a long description is cut at a word, never inside a character", () => {
  const original = `A photo of ${"a very long street ".repeat(30)}`;
  const long = cleanDescription(original);
  assert.ok(Array.from(long).length <= DESCRIPTION_CHARS);
  assert.ok(long.endsWith("…"));
  // what's kept ends where a word of the original did
  assert.ok(original.startsWith(`${long.slice(0, -1)} `));
  const emoji = cleanDescription("🚀".repeat(DESCRIPTION_CHARS + 10));
  assert.equal(Array.from(emoji).length, DESCRIPTION_CHARS);
  assert.ok(emoji.endsWith("…"));
});

test("Gemini is never sent a GIF; every provider gets PNG and WebP", () => {
  assert.equal(canDescribe("gemini", "image/gif"), false);
  for (const provider of ["openai", "anthropic", "gemini", "mock"] as const) {
    assert.equal(canDescribe(provider, "image/png"), true);
    assert.equal(canDescribe(provider, "image/webp"), true);
  }
  assert.equal(canDescribe("anthropic", "image/gif"), true);
});

test("the describe request sends the picture with its own prompt and no tools", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const request = describeRequest("image/png", png);
  assert.equal(request.system, DESCRIBE_SYSTEM);
  assert.equal(request.tools, undefined);
  assert.deepEqual(request.images, [{ mediaType: "image/png", base64: png.toString("base64") }]);
});

test("the mock describes the picture it was sent, by its size", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const answer = await createLLM({ provider: "mock", model: "mock-large", apiKey: "" }).generate(describeRequest("image/png", png));
  assert.equal(answer.text, "A test picture, 1 by 1 pixels.");
});

test("the describe prompt leads with its word limit and quotes only the words that matter", () => {
  assert.match(DESCRIBE_SYSTEM, new RegExp(`^At most ${DESCRIPTION_WORDS} words`, "m"));
  assert.match(DESCRIBE_SYSTEM, /never transcribe/);
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const answering = (reply: unknown): Fetch =>
  (async () => new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } })) as Fetch;

// Claude transcribing a screenshot of ChalkLine's landing page until 300 tokens cut it off mid-word, and the same text from the others
const cutOffText = anthropicReplies.describeCutOff.content[0]!.text;
const CUT_OFF = {
  anthropic: anthropicReplies.describeCutOff,
  openai: { ...openaiReplies.text, choices: [{ ...openaiReplies.text.choices[0], message: { role: "assistant", content: cutOffText }, finish_reason: "length" }] },
  gemini: { ...geminiReplies.text, candidates: [{ content: { role: "model", parts: [{ text: cutOffText }] }, finishReason: "MAX_TOKENS" }] },
};

for (const provider of ["anthropic", "openai", "gemini"] as const) {
  test(`${provider}: a description cut off by the token limit keeps its whole sentences, up to ${DESCRIPTION_WORDS} words; anything else cut off is still a 422`, async () => {
    const llm = createLLM({ provider, model: "m-1", apiKey: "k", fetch: answering(CUT_OFF[provider]) });
    const answer = await llm.generate(describeRequest("image/png", PNG));
    assert.equal(answer.truncated, true);
    assert.equal(
      descriptionOf(answer),
      'This is a screenshot of a website homepage for "ChalkLine," a shared whiteboard tool. The header has navigation links "Screens," "About," "Get started," "Github," and a "Sign in" button. The central headline reads "Think out loud, draw it together."',
    );
    const { keepCutOff: _, ...plain } = describeRequest("image/png", PNG);
    await assert.rejects(llm.generate(plain), (err: unknown) => err instanceof ProviderError && err.status === 422);
  });
}

test("a cut-off description with no whole sentence keeps nothing, and a sentence ends outside quotes", () => {
  const cut = (text: string) => descriptionOf({ text, toolCalls: [], usage: { input: 0, output: 0 }, truncated: true });
  assert.equal(cut("A screenshot of a login pa"), "");
  assert.equal(cut('A poster. It reads "Open late. Free entry'), "A poster.");
  // the first whole sentence stays however long it is; the next only while they fit
  const long = `${"word ".repeat(DESCRIPTION_WORDS + 5).trim()}.`;
  assert.equal(wholeSentences(`${long} Next one. Cut`), long);
  const fifteen = `${"word ".repeat(14)}end.`;
  assert.equal(wholeSentences(`${fifteen} ${fifteen} ${fifteen} Cut`), `${fifteen} ${fifteen}`);
  // an answer that finished is used whole
  assert.equal(descriptionOf({ text: "A chart. Of sales", toolCalls: [], usage: { input: 0, output: 0 } }), "A chart. Of sales");
});
