import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { freeLLM, llmFor, resting, stepsFor } from "../src/house";
import { FREE_TARGET } from "../src/keys";
import { ProviderError } from "../src/providers";
import geminiReplies from "./fixtures/gemini.json";

const said = (text: string) => ({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const ask = { system: "s", prompt: "p", maxTokens: 4096 };

/** Free keys set and fetch faked: `answer` gets each request's URL and body, and says what the provider replies. */
function freeKeys(t: TestContext, answer: (url: string, body: any) => { status: number; body: unknown }, keys = ["FREE_GROQ_KEY", "FREE_OPENROUTER_KEY", "FREE_GEMINI_KEY"]) {
  const saved = Object.fromEntries(["FREE_GROQ_KEY", "FREE_OPENROUTER_KEY", "FREE_GEMINI_KEY", "FREE_DEEPSEEK_KEY"].map((k) => [k, process.env[k]]));
  for (const k of Object.keys(saved)) delete process.env[k];
  for (const k of keys) process.env[k] = "test-key";
  resting.clear();
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    resting.clear();
  });
  const seen: { url: string; model: string; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    seen.push({ url, model: body.model ?? url, body });
    const reply = answer(url, body);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  });
  t.mock.method(console, "warn", () => {});
  return seen;
}

test("a busy free step rests and the next one answers; the next request skips it", async (t) => {
  const seen = freeKeys(t, (_url, body) => (body.model === "openai/gpt-oss-120b" ? { status: 429, body: { error: { message: "slow down" } } } : { status: 200, body: said("hi") }));
  assert.equal((await freeLLM().generate(ask)).text, "hi");
  assert.deepEqual(seen.map((s) => s.model), ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  await freeLLM().generate(ask);
  assert.equal(seen[2]!.model, "openai/gpt-oss-20b");
});

test("a step that turns one request down (a misspelt tool) doesn't rest", async (t) => {
  let first = true;
  const seen = freeKeys(t, () => (first ? ((first = false), { status: 400, body: { error: { code: "tool_use_failed" } } }) : { status: 200, body: said("hi") }));
  await freeLLM().generate(ask);
  await freeLLM().generate(ask);
  assert.deepEqual(seen.map((s) => s.model), ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"]);
});

test("pictures go only to Gemini, and with no Gemini key free AI says it can't read them", async (t) => {
  const picture = { ...ask, images: [{ mediaType: "image/png", base64: "AAAA" }] };
  const seen = freeKeys(t, () => ({ status: 200, body: geminiReplies.text }));
  assert.equal((await freeLLM().generate(picture)).text, "ready");
  assert.match(seen[0]!.url, /generativelanguage\.googleapis\.com/);

  freeKeys(t, () => ({ status: 200, body: said("hi") }), ["FREE_GROQ_KEY"]);
  await assert.rejects(freeLLM().generate(picture), (err: unknown) => err instanceof ProviderError && err.status === 429 && /can't read pictures/.test(err.message));
});

test("short requests go to Qwen first; gpt-oss, when it gets one, thinks little with room to spare", async (t) => {
  const seen = freeKeys(t, (_url, body) => (body.model === "qwen/qwen3.8-27b" ? { status: 429, body: {} } : { status: 200, body: said("draw") }));
  await freeLLM().generate({ ...ask, maxTokens: 20 });
  await freeLLM().generate({ ...ask, maxTokens: 12_000 });
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-120b"]);
  assert.equal(seen[1]!.body.reasoning_effort, "low");
  assert.ok(seen[1]!.body.max_tokens > 20);
  assert.equal(seen[2]!.body.reasoning_effort, undefined);
});

test("when every step is resting, free AI says it's busy for today, a 429", async (t) => {
  freeKeys(t, () => ({ status: 200, body: said("hi") }));
  for (const { index } of stepsFor(false)) resting.set(index, Date.now() + 60_000);
  await assert.rejects(freeLLM().generate(ask), (err: unknown) => err instanceof ProviderError && err.status === 429 && /busy for today/.test(err.message));
});

test("the free target goes to the free chain, never to a provider with an empty key", async (t) => {
  const seen = freeKeys(t, () => ({ status: 200, body: said("hi") }));
  await llmFor(FREE_TARGET).generate(ask);
  assert.match(seen[0]!.url, /^https:\/\/api\.groq\.com\//);
});
