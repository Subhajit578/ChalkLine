import { test } from "node:test";
import assert from "node:assert/strict";
import { isProvider, listModels, MOCK_VALID_KEY, ProviderError, send, splitModels, type Fetch } from "../../src/ai/providers";
import geminiReplies from "./fixtures/gemini.json";

/** A fetch that gives every call the same answer, and counts the calls. */
function answering(body: unknown, status: number) {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(url);
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as Fetch;
  return { fetch, calls };
}

const refusedWith = (message: string, status: number) => (err: unknown) => {
  assert.ok(err instanceof ProviderError);
  assert.equal(err.message, message);
  assert.equal(err.status, status);
  return true;
};

test("the mock provider accepts its key and lists models", async () => {
  assert.deepEqual(await listModels("mock", MOCK_VALID_KEY), ["mock-image", "mock-large", "mock-small"]);
});

test("a key's models split by name: image models get their own list, and nothing that can't chat stays in the chat list", () => {
  // gpt-live is a voice model on its own endpoint, codex and pro models answer only on the Responses API, search models take no tools
  const openai = [
    "gpt-5", "gpt-4o-mini", "o3", "gpt-image-1.5", "gpt-image-1-mini", "chatgpt-image-latest", "dall-e-3", "gpt-4o-mini-tts", "gpt-4o-transcribe", "gpt-realtime", "gpt-audio", "gpt-live-1", "gpt-live-1.1",
    "gpt-5.3-codex", "gpt-5.1-codex-mini", "codex-mini-latest", "gpt-5.2-pro", "gpt-5.5-pro", "gpt-5-pro-2025-10-06", "o3-pro", "gpt-5-search-api", "gpt-5-search-api-2025-10-14",
  ];
  assert.deepEqual(splitModels("openai", openai), {
    models: ["gpt-5", "gpt-4o-mini", "o3"],
    imageModels: ["gpt-image-1.5", "gpt-image-1-mini", "chatgpt-image-latest", "dall-e-3"],
  });
  // Nano Banana makes images, Lyria makes music, Deep Research can't be reached through generateContent; Robotics-ER and the pro models chat with tools
  const gemini = [
    "gemini-2.5-pro", "gemini-3.1-pro-preview", "gemini-pro-latest", "gemini-2.5-flash", "gemini-2.5-flash-image", "gemini-3-pro-image-preview", "gemini-2.5-flash-preview-tts", "gemma-3-27b-it",
    "gemini-nano-banana-2.1", "gemini-nano-banana-3", "nano-banana-pro-preview", "lyria-3-clip-preview", "lyria-3-pro-preview", "lyria-3.5",
    "deep-research-max-preview-04-2026", "gemini-robotics-er-2-preview",
  ];
  assert.deepEqual(splitModels("gemini", gemini), {
    models: ["gemini-2.5-pro", "gemini-3.1-pro-preview", "gemini-pro-latest", "gemini-2.5-flash", "gemma-3-27b-it", "gemini-robotics-er-2-preview"],
    imageModels: ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "gemini-nano-banana-2.1", "gemini-nano-banana-3", "nano-banana-pro-preview"],
  });
  assert.deepEqual(splitModels("anthropic", ["claude-opus-5-5", "claude-haiku-5-5"]), { models: ["claude-opus-5-5", "claude-haiku-5-5"], imageModels: [] });
});

test("gemini answers a bad key with a 400, which reads as a refused key; any other 400 is still a rejected request", async () => {
  const bad = answering(geminiReplies.badKey, 400);
  await assert.rejects(
    listModels("gemini", "AIza-typo-this-is-not-a-real-key", null, bad.fetch),
    refusedWith("That key was refused by Gemini - check it was copied whole and hasn't been revoked", 400),
  );
  const other = answering({ error: { code: 400, message: "no", status: "INVALID_ARGUMENT", details: [{ reason: "SOMETHING_ELSE" }] } }, 400);
  await assert.rejects(listModels("gemini", "k", null, other.fetch), refusedWith("Gemini rejected the request - check the model chosen in AI keys", 400));
});

test("a key out of credit says so and is never retried: a 402 from any provider, or OpenAI's 429 with a billing code", async () => {
  const cases: [string, unknown, number][] = [
    ["gemini", { error: { code: 402, message: "Your prepay credit balance is depleted.", status: "PAYMENT_REQUIRED" } }, 402],
    ["anthropic", { type: "error", error: { type: "billing_error", message: "no" } }, 402],
    ["openai", { error: { code: "credit_balance_exhausted", type: "insufficient_quota" } }, 429],
  ];
  for (const [provider, body, status] of cases) {
    const answer = answering(body, status);
    const name = { gemini: "Gemini", anthropic: "Anthropic", openai: "OpenAI" }[provider]!;
    await assert.rejects(
      send(provider as "gemini", { url: "https://provider.test/x", headers: {} }, { timeoutMs: 1000, fetch: answer.fetch }),
      refusedWith(`${name} says this key's credit has run out - add credit in your ${name} billing, or use another key`, 402),
    );
    assert.equal(answer.calls.length, 1);
  }
  // a spend limit someone set has its own sentence, and isn't retried either
  for (const code of ["organization_spend_limit_exceeded", "project_spend_limit_exceeded", "api_key_spend_limit_exceeded"]) {
    const answer = answering({ error: { code, type: "insufficient_quota" } }, 429);
    await assert.rejects(
      send("openai", { url: "https://provider.test/x", headers: {} }, { timeoutMs: 1000, fetch: answer.fetch }),
      refusedWith("OpenAI says this key has reached a spend limit - raise it in your OpenAI settings, or use another key", 402),
    );
    assert.equal(answer.calls.length, 1);
  }
  // a 429 without one is still a rate limit
  await assert.rejects(send("openai", { url: "https://provider.test/x", headers: {} }, { timeoutMs: 1000, fetch: answering({ error: { code: "rate_limit_exceeded" } }, 429).fetch }), refusedWith("OpenAI is rate limiting this key - try again shortly", 429));
});

test("Gemini's free tier says which limit was hit: a model it leaves out, a day's allowance, or a minute's", async () => {
  // Google's own 429, cut down: the quota id says which limit, and a limit of 0 means the model isn't on the free tier
  const quota = (quotaId: string, limit: number) => ({
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: `You exceeded your current quota.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: ${limit}, model: m`,
      details: [{ violations: [{ quotaId }] }, { retryDelay: "30s" }],
    },
  });
  const refused = (body: unknown) => send("gemini", { url: "https://provider.test/x", headers: {} }, { timeoutMs: 1000, fetch: answering(body, 429).fetch });
  await assert.rejects(
    refused(quota("GenerateRequestsPerDayPerProjectPerModel-FreeTier", 0)),
    refusedWith("Gemini's free tier doesn't include this model - choose another in AI keys, or turn on billing for this key's project", 402),
  );
  await assert.rejects(
    refused(quota("GenerateRequestsPerDayPerProjectPerModel-FreeTier", 20)),
    refusedWith("Gemini's free limit for this model is used up for today - choose another model in AI keys, or try again tomorrow", 429),
  );
  await assert.rejects(refused(quota("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", 5)), refusedWith("Gemini is rate limiting this key - try again shortly", 429));
  // a paid key's rate limit names no free-tier quota
  await assert.rejects(refused({ error: { code: 429, message: "Resource exhausted, limit: 0", status: "RESOURCE_EXHAUSTED" } }), refusedWith("Gemini is rate limiting this key - try again shortly", 429));
});

test("a refusal handed to onRefusal holds no part of a key: OpenAI's 401 repeats it masked, and any key is taken out", async () => {
  const bodies: unknown[] = [];
  const onRefusal = (_status: number, body: unknown) => bodies.push(body);
  const request = { url: "https://provider.test/x", headers: {} };
  // shaped like OpenAI's real reply to a bad key
  const openai401 = {
    error: {
      message: "Incorrect API key provided: sk-proj-****************************************Ab1c. You can find your API key at https://platform.openai.com/account/api-keys.",
      type: "invalid_request_error",
      param: null,
      code: "invalid_api_key",
    },
  };
  await assert.rejects(
    send("openai", request, { timeoutMs: 1000, fetch: answering(openai401, 401).fetch, onRefusal }),
    refusedWith("That key was refused by OpenAI - check it was copied whole and hasn't been revoked", 400),
  );
  const named = { error: { message: "keys sk-ant-api03-AbC_d-123, AIzaSyD-x_y1 and sk-abc***xyz; Incorrect API key provided: my.typo", note: "a task-123 stays" } };
  await assert.rejects(send("openai", request, { timeoutMs: 1000, fetch: answering(named, 400).fetch, onRefusal }));
  assert.deepEqual(bodies, [
    { error: { ...openai401.error, message: "Incorrect API key provided: <key>. You can find your API key at https://platform.openai.com/account/api-keys." } },
    { error: { message: "keys <key>, <key> and <key>; Incorrect API key provided: <key>", note: "a task-123 stays" } },
  ]);
});

test("a refusal's status and body go to onRefusal, for LAST_REPLY, and never into the error shown to the user", async () => {
  const seen: unknown[] = [];
  const onRefusal = (status: number, body: unknown) => seen.push({ status, body });
  const request = { url: "https://provider.test/x", headers: {} };
  await assert.rejects(send("gemini", request, { timeoutMs: 1000, fetch: answering(geminiReplies.badKey, 400).fetch, onRefusal }), (err: unknown) => {
    assert.ok(err instanceof ProviderError && !err.message.includes("API key not valid"));
    return true;
  });
  // an error page that isn't JSON is kept as its text
  await assert.rejects(send("openai", request, { timeoutMs: 1000, fetch: answering("<html>Not Found</html>", 404).fetch, onRefusal }));
  assert.deepEqual(seen, [
    { status: 400, body: geminiReplies.badKey },
    { status: 404, body: "<html>Not Found</html>" },
  ]);
});

test("the mock provider refuses any other key, without echoing it", async () => {
  await assert.rejects(listModels("mock", "sk-wrong"), (err: unknown) => {
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 400);
    assert.ok(!err.message.includes("sk-wrong"));
    return true;
  });
});

test("an unreachable provider becomes a friendly 502", async () => {
  await assert.rejects(listModels("openai-compatible", "k", "http://127.0.0.1:9"), (err: unknown) => {
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 502);
    return true;
  });
});

test("known providers are recognised; unknown ones are not", () => {
  assert.ok(isProvider("openai") && isProvider("anthropic") && isProvider("gemini"));
  assert.equal(isProvider("cohere"), false);
});
