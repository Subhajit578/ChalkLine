import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { FREE_STEP_MS, FREE_TRIES, freeLLM, llmFor, rest, resting, stepsFor } from "../src/house";
import { FREE_TARGET } from "../src/keys";
import { KEY_LIKE, ProviderError } from "../src/providers";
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
    // status 0: a provider that never answers, until the request is called off
    if (reply.status === 0) {
      return new Promise<Response>((_resolve, reject) => {
        const stop = () => reject(new DOMException("aborted", "AbortError"));
        if (init.signal?.aborted) stop();
        init.signal?.addEventListener("abort", stop);
      });
    }
    if (typeof reply.body === "string") return new Response(reply.body, { status: reply.status, headers: { "Content-Type": "text/event-stream" } });
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "Content-Type": "application/json" } });
  });
  t.mock.method(console, "warn", () => {});
  return seen;
}

test("a busy free step rests and the next one answers; the next request skips it", async (t) => {
  const seen = freeKeys(t, (_url, body) => (body.model === "qwen/qwen3.8-27b" ? { status: 429, body: { error: { message: "slow down" } } } : { status: 200, body: said("hi") }));
  assert.equal((await freeLLM().generate(ask)).text, "hi");
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
  await freeLLM().generate(ask);
  assert.equal(seen[2]!.model, "openai/gpt-oss-120b");
});

test("a step that turns one request down (a misspelt tool) doesn't rest", async (t) => {
  let first = true;
  const seen = freeKeys(t, () => (first ? ((first = false), { status: 400, body: { error: { code: "tool_use_failed" } } }) : { status: 200, body: said("hi") }));
  await freeLLM().generate(ask);
  await freeLLM().generate(ask);
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
});

test("pictures go only to Gemini, and with no Gemini key free AI says it can't read them", async (t) => {
  const picture = { ...ask, images: [{ mediaType: "image/png", base64: "AAAA" }] };
  const seen = freeKeys(t, () => ({ status: 200, body: geminiReplies.text }));
  assert.equal((await freeLLM().generate(picture)).text, "ready");
  assert.match(seen[0]!.url, /generativelanguage\.googleapis\.com/);

  freeKeys(t, () => ({ status: 200, body: said("hi") }), ["FREE_GROQ_KEY"]);
  await assert.rejects(freeLLM().generate(picture), (err: unknown) => err instanceof ProviderError && err.status === 429 && /can't read pictures/.test(err.message));
});

test("Qwen answers first; gpt-oss, when it gets a short request, thinks little with room to spare", async (t) => {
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

/** An OpenAI-style stream of these pieces, then an error partway if `fails`. */
const streamOf = (pieces: string[], fails = false) =>
  pieces.map((text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`).join("") +
  (fails ? `data: ${JSON.stringify({ error: { message: "upstream broke" } })}\n\n` : `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);

test("a stream that fails before its first words moves to the next step", async (t) => {
  const seen = freeKeys(t, (_url, body) => (body.model === "qwen/qwen3.8-27b" ? { status: 429, body: {} } : { status: 200, body: streamOf(["Hel", "lo"]) }));
  const pieces: string[] = [];
  const answer = await freeLLM().stream(ask, (text) => pieces.push(text));
  assert.equal(answer.text, "Hello");
  assert.deepEqual(pieces, ["Hel", "lo"]);
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
});

test("a stream that fails after its first words stops there: no second answer is started under the first", async (t) => {
  const seen = freeKeys(t, () => ({ status: 200, body: streamOf(["Half an answer"], true) }));
  const pieces: string[] = [];
  await assert.rejects(freeLLM().stream(ask, (text) => pieces.push(text)), ProviderError);
  assert.deepEqual(pieces, ["Half an answer"]);
  assert.equal(seen.length, 1);
});

test("a request too large for a step (413) moves on without resting it, so one big board can't silence Groq for everyone", async (t) => {
  let big = true;
  const seen = freeKeys(t, (_url, body) =>
    big && body.model !== "openai/gpt-oss-20b" ? { status: 413, body: { error: { message: "Request too large" } } } : { status: 200, body: said("ok") },
  );
  await freeLLM().generate(ask);
  big = false;
  await freeLLM().generate(ask);
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]);
});

test(`one request calls at most ${FREE_TRIES} steps, however many turn it down`, async (t) => {
  const seen = freeKeys(t, () => ({ status: 400, body: { error: { message: "bad" } } }));
  await assert.rejects(freeLLM().generate(ask), (err: unknown) => err instanceof ProviderError && err.status === 502);
  assert.equal(seen.length, FREE_TRIES);
});

test("how long a step rests: a minute when busy, five when down, to midnight UTC when its day is used up, not at all for a bad request", () => {
  const now = Date.UTC(2026, 11, 18, 15, 30);
  const restsFor = (err: unknown) => {
    resting.clear();
    rest(0, err, now);
    return resting.get(0);
  };
  assert.equal(restsFor(new ProviderError("x is rate limiting this key", 429)), now + 60_000);
  assert.equal(restsFor(new ProviderError("x is having trouble (500)", 502)), now + 5 * 60_000);
  assert.equal(restsFor(new ProviderError("x's free limit for this model is used up for today", 429)), Date.UTC(2026, 11, 19));
  assert.equal(restsFor(new ProviderError("x says this key's credit has run out", 402)), Date.UTC(2026, 11, 19));
  assert.equal(restsFor(new ProviderError("x rejected the request", 400)), undefined);
  assert.equal(restsFor(new ProviderError("x says that request is too large", 413)), undefined);
  resting.clear();
});

test("Groq, OpenRouter and Google keys are masked in a provider's refusal, as OpenAI's are", () => {
  const masked = "keys gsk_abcDEF123 and sk-or-v1-0a1b2c and AQ.Ab8RN6_x-y and AIzaSyD-9 end".replace(KEY_LIKE, "<key>");
  assert.equal(masked, "keys <key> and <key> and <key> and <key> end");
});

test(`a free step that hangs is given up on after ${FREE_STEP_MS / 1000} s and rests; the next one answers`, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const seen = freeKeys(t, (_url, body) => (body.model === "qwen/qwen3.8-27b" ? { status: 0, body: null } : { status: 200, body: said("hi") }));
  const asked = freeLLM().generate(ask);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(FREE_STEP_MS);
  assert.equal((await asked).text, "hi");
  assert.deepEqual(seen.map((s) => s.model), ["qwen/qwen3.8-27b", "openai/gpt-oss-120b"]);
  assert.ok((resting.get(0) ?? 0) > Date.now());
});

test("the person calling a request off is never mistaken for a slow step", async (t) => {
  const seen = freeKeys(t, () => ({ status: 0, body: null }));
  const controller = new AbortController();
  const asked = freeLLM().generate({ ...ask, signal: controller.signal });
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(asked, (err: unknown) => err instanceof ProviderError && err.status === 499);
  assert.equal(seen.length, 1);
  assert.equal(resting.size, 0);
});
