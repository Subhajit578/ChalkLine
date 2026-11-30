import { test } from "node:test";
import assert from "node:assert/strict";
import { createLLM, validateToolCalls } from "./llm";
import { ProviderError, type Fetch, type Provider } from "./providers";
import { geminiSchema } from "./adapters/gemini";
import { DRAW_TOOLS, toShape } from "./drawTools";
import openaiReplies from "./fixtures/openai.json";
import anthropicReplies from "./fixtures/anthropic.json";
import geminiReplies from "./fixtures/gemini.json";

const KEY = "sk-secret-test-key-1234567890";
const REPLIES = { openai: openaiReplies, anthropic: anthropicReplies, gemini: geminiReplies } as const;

type Seen = { url: string; headers: Record<string, string>; body: any };

/** A fetch that records the request and answers with a recorded provider reply. */
function fakeFetch(reply: unknown, status = 200, seen: Seen[] = []): Fetch {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(reply), { status, headers: { "Content-Type": "application/json" } });
  }) as Fetch;
}

const ask = { system: "sys", prompt: "draw", tools: DRAW_TOOLS, maxTokens: 500 };

for (const provider of ["openai", "anthropic", "gemini"] as const) {
  test(`${provider}: tool calls come back in our shape`, async () => {
    const seen: Seen[] = [];
    const llm = createLLM({ provider, model: "m-1", apiKey: KEY, fetch: fakeFetch(REPLIES[provider].tools, 200, seen) });
    const answer = await llm.generate(ask);
    assert.deepEqual(answer.toolCalls.map((c) => c.name), ["add_rect", "add_text"]);
    assert.deepEqual(answer.toolCalls[0]!.args, { x: 0, y: 0, width: 160, height: 80, color: "blue" });
    assert.deepEqual(answer.usage, { input: 210, output: 64 });
    assert.equal(seen.length, 1);
    assert.ok(JSON.stringify(seen[0]!.headers).includes(KEY), "the key travels in a header");
    assert.ok(!seen[0]!.url.includes(KEY), "never in the URL");
  });

  test(`${provider}: a plain text answer`, async () => {
    const llm = createLLM({ provider, model: "m-1", apiKey: KEY, fetch: fakeFetch(REPLIES[provider].text) });
    const answer = await llm.generate({ system: "s", prompt: "say ready", maxTokens: 10 });
    assert.equal(answer.text, "ready");
    assert.deepEqual(answer.toolCalls, []);
  });

  test(`${provider}: a refused key is a friendly error without the key`, async () => {
    const llm = createLLM({ provider, model: "m-1", apiKey: KEY, fetch: fakeFetch({ error: { message: `bad key ${KEY}` } }, 401) });
    await assert.rejects(llm.generate(ask), (err: unknown) => {
      assert.ok(err instanceof ProviderError);
      assert.match(err.message, /refused/);
      assert.ok(!err.message.includes(KEY));
      return true;
    });
  });
}

test("each provider's request is in its own dialect", async () => {
  const bodies: Record<string, any> = {};
  for (const provider of ["openai", "anthropic", "gemini"] as Provider[]) {
    const seen: Seen[] = [];
    await createLLM({ provider, model: "m-1", apiKey: KEY, fetch: fakeFetch(REPLIES[provider as "openai"].tools, 200, seen) }).generate(ask);
    bodies[provider] = seen[0];
  }
  assert.equal(bodies.openai.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(bodies.openai.body.tools[0].type, "function");
  assert.equal(bodies.openai.body.max_completion_tokens, 500);
  assert.equal(bodies.anthropic.url, "https://api.anthropic.com/v1/messages");
  assert.ok(bodies.anthropic.body.tools[0].input_schema.properties.width);
  assert.equal(bodies.anthropic.headers["anthropic-version"], "2023-06-01");
  assert.match(bodies.gemini.url, /models\/m-1:generateContent$/);
  assert.ok(bodies.gemini.body.tools[0].functionDeclarations[0].parameters.properties.x);
});

test("openai-compatible uses the given base URL and max_tokens", async () => {
  const seen: Seen[] = [];
  await createLLM({
    provider: "openai-compatible",
    model: "llama3",
    apiKey: KEY,
    baseUrl: "http://localhost:11434/v1/",
    fetch: fakeFetch(REPLIES.openai.text, 200, seen),
  }).generate({ system: "s", prompt: "p", maxTokens: 50 });
  assert.equal(seen[0]!.url, "http://localhost:11434/v1/chat/completions");
  assert.equal(seen[0]!.body.max_tokens, 50);
});

test("a server error is retried once, then reported", async () => {
  let calls = 0;
  const flaky = (async () => {
    calls++;
    return calls === 1
      ? new Response("{}", { status: 503 })
      : new Response(JSON.stringify(REPLIES.openai.text), { status: 200 });
  }) as unknown as Fetch;
  const answer = await createLLM({ provider: "openai", model: "m", apiKey: KEY, fetch: flaky }).generate({ system: "s", prompt: "p", maxTokens: 5 });
  assert.equal(answer.text, "ready");
  assert.equal(calls, 2);
});

test("OpenAI tool arguments that are not JSON are rejected by validation, not thrown", async () => {
  const broken = structuredClone(REPLIES.openai.tools);
  broken.choices[0]!.message.tool_calls![0]!.function.arguments = "{not json";
  const answer = await createLLM({ provider: "openai", model: "m", apiKey: KEY, fetch: fakeFetch(broken) }).generate(ask);
  const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
  assert.equal(valid.length, 1);
  assert.equal(rejected, 1);
});

test("validation refuses unknown tools and out-of-range arguments", () => {
  const { valid, rejected } = validateToolCalls(DRAW_TOOLS, [
    { name: "delete_everything", args: {} },
    { name: "add_rect", args: { x: 0, y: 0, width: 1e9, height: 10, color: "blue" } },
    { name: "add_rect", args: { x: 0, y: 0, width: 50, height: 50, color: "#ff0000" } },
    { name: "add_text", args: { x: 1, y: 2, text: "ok", color: "ink" } },
  ]);
  assert.equal(valid.length, 1);
  assert.equal(rejected, 3);
});

test("Gemini's schema keeps only what Gemini accepts", () => {
  const cleaned = geminiSchema({
    type: "object",
    additionalProperties: false,
    properties: { x: { type: "number", minimum: 0 }, tags: { type: "array", items: { type: "string", maxLength: 3 } } },
    required: ["x"],
  });
  assert.deepEqual(cleaned, {
    type: "object",
    properties: { x: { type: "number" }, tags: { type: "array", items: { type: "string" } } },
    required: ["x"],
  });
});

test("the mock draws the diagram without a network", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-large", apiKey: "x" }).generate(ask);
  const shapes = validateToolCalls(DRAW_TOOLS, answer.toolCalls).valid.map(toShape);
  assert.equal(shapes.length, 5);
  assert.ok(shapes.every((s) => s !== null));
  assert.deepEqual(shapes.map((s) => s!.type), ["rect", "text", "arrow", "rect", "text"]);
});

test("mock-small ignores tools, like a model that cannot draw", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-small", apiKey: "x" }).generate(ask);
  assert.deepEqual(answer.toolCalls, []);
});
