import { test } from "node:test";
import assert from "node:assert/strict";
import { createLLM, validateToolCalls } from "../../src/ai/llm";
import { ProviderError, send, type Fetch, type Provider } from "../../src/ai/providers";
import { THINKING_ROOM } from "../../src/ai/types";
import { geminiSchema } from "../../src/ai/adapters/gemini";
import { allConnected, DRAW_TOOLS, toShapes } from "../../src/ai/drawTools";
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

// one round unless a test says otherwise: these check each provider's dialect, and the rounds have tests of their own
const ask = { system: "sys", prompt: "draw", tools: DRAW_TOOLS, maxTokens: 500, finished: () => true };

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

const CUT_OFF = {
  openai: { ...openaiReplies.tools, choices: [{ ...openaiReplies.tools.choices[0], finish_reason: "length" }] },
  anthropic: { ...anthropicReplies.tools, stop_reason: "max_tokens" },
  gemini: { ...geminiReplies.tools, candidates: [{ ...geminiReplies.tools.candidates[0], finishReason: "MAX_TOKENS" }] },
};

for (const provider of ["openai", "anthropic", "gemini"] as const) {
  test(`${provider}: a reply cut off by the token limit is a clear 422, not half a drawing`, async () => {
    const llm = createLLM({ provider, model: "m-1", apiKey: KEY, fetch: fakeFetch(CUT_OFF[provider]) });
    await assert.rejects(llm.generate(ask), (err: unknown) => {
      assert.ok(err instanceof ProviderError);
      assert.equal(err.status, 422);
      assert.match(err.message, /ran out of room/);
      return true;
    });
  });
}

test("models that think before answering get room for it; others get the budget asked for", async () => {
  const budget = async (provider: "openai" | "gemini", model: string) => {
    const seen: Seen[] = [];
    await createLLM({ provider, model, apiKey: KEY, fetch: fakeFetch(REPLIES[provider].tools, 200, seen) }).generate(ask);
    const body = seen[0]!.body;
    return provider === "openai" ? body.max_completion_tokens : body.generationConfig.maxOutputTokens;
  };
  assert.equal(await budget("openai", "gpt-5-mini"), 500 + THINKING_ROOM);
  assert.equal(await budget("openai", "o4-mini"), 500 + THINKING_ROOM);
  assert.equal(await budget("openai", "gpt-4o"), 500);
  assert.equal(await budget("gemini", "gemini-2.5-flash"), 500 + THINKING_ROOM);
  assert.equal(await budget("gemini", "gemini-3-pro-preview"), 500 + THINKING_ROOM);
  assert.equal(await budget("gemini", "gemini-2.0-flash"), 500);
});

/** A provider that never answers: the call ends only when its signal is aborted. */
const silent = ((_url: string, init: RequestInit) =>
  new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))) as unknown as Fetch;

test("a provider that takes too long is a 504 saying so, not 'couldn't reach'", async () => {
  // AbortSignal.timeout's timer does not hold the process open by itself; a server's sockets do
  const alive = setInterval(() => {}, 1000);
  try {
    await assert.rejects(send("openai", { url: "https://example.test", headers: {} }, { timeoutMs: 20, fetch: silent }), (err: unknown) => {
      assert.ok(err instanceof ProviderError);
      assert.equal(err.status, 504);
      assert.match(err.message, /took too long/);
      return true;
    });
  } finally {
    clearInterval(alive);
  }
});

test("cancelling aborts the provider call itself", async () => {
  let signal: AbortSignal | undefined;
  const watching = ((url: string, init: RequestInit) => {
    signal = init.signal!;
    return silent(url, init);
  }) as unknown as Fetch;
  const controller = new AbortController();
  const asked = createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch: watching }).generate({ ...ask, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(asked, (err: unknown) => err instanceof ProviderError && err.status === 499);
  assert.equal(signal?.aborted, true);
});

/** A fetch that answers each request with the next reply in turn, as a model does over rounds. */
function turns(replies: unknown[], seen: Seen[] = [], statuses: number[] = []): Fetch {
  return (async (url: string, init: RequestInit) => {
    const i = seen.length;
    seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const reply = replies[Math.min(i, replies.length - 1)];
    return new Response(JSON.stringify(reply), { status: statuses[i] ?? 200, headers: { "Content-Type": "application/json" } });
  }) as Fetch;
}

type Call = { id: string; name: string; args: object };

/** One reply holding these tool calls (or only text), shaped the way that provider sends it. */
function replyWith(provider: "openai" | "anthropic" | "gemini", calls: Call[], usage: [number, number], text = ""): any {
  if (provider === "anthropic") {
    return {
      content: [...(text ? [{ type: "text", text }] : []), ...calls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args }))],
      stop_reason: calls.length ? "tool_use" : "end_turn",
      usage: { input_tokens: usage[0], output_tokens: usage[1] },
    };
  }
  if (provider === "openai") {
    const tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } }));
    return {
      choices: [{ message: { role: "assistant", content: text || null, ...(calls.length && { tool_calls }) }, finish_reason: calls.length ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: usage[0], completion_tokens: usage[1] },
    };
  }
  const parts = [...(text ? [{ text }] : []), ...calls.map((c) => ({ functionCall: { name: c.name, args: c.args }, thoughtSignature: `sig-${c.id}` }))];
  return { candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: usage[0], candidatesTokenCount: usage[1] } };
}

// how Claude answered a pipeline request: boxes with ids, and the arrows held back for a second turn
const BOXES: Call[] = [
  { id: "c1", name: "add_rect", args: { id: "raw", x: 0, y: 0, width: 160, height: 70, color: "blue", label: "Raw data" } },
  { id: "c2", name: "add_rect", args: { id: "store", x: 240, y: 0, width: 160, height: 70, color: "green", kind: "cylinder", label: "Vector store" } },
];
const ARROWS: Call[] = [{ id: "c3", name: "connect", args: { from: "raw", to: "store", color: "ink" } }];

/** The conversation the second request must carry: the first one, the model's turn as it came, then each call answered. */
const CARRIED_ON: Record<"openai" | "anthropic" | "gemini", (first: any, round1: any) => [string, unknown[]]> = {
  anthropic: (first, round1) => [
    "messages",
    [...first.messages, { role: "assistant", content: round1.content }, { role: "user", content: BOXES.map((c) => ({ type: "tool_result", tool_use_id: c.id, content: "Done." })) }],
  ],
  openai: (first, round1) => [
    "messages",
    [...first.messages, { role: "assistant", content: null, tool_calls: round1.choices[0].message.tool_calls }, ...BOXES.map((c) => ({ role: "tool", tool_call_id: c.id, content: "Done." }))],
  ],
  // thought signatures and all: Gemini's thinking models refuse a turn without them
  gemini: (first, round1) => [
    "contents",
    [...first.contents, round1.candidates[0].content, { role: "user", parts: BOXES.map((c) => ({ functionResponse: { name: c.name, response: { result: "Done." } } })) }],
  ],
};

for (const provider of ["openai", "anthropic", "gemini"] as const) {
  test(`${provider}: a model that holds its arrows back for a second turn still gets them drawn`, async () => {
    const seen: Seen[] = [];
    const round1 = replyWith(provider, BOXES, [100, 50]);
    const fetch = turns([round1, replyWith(provider, ARROWS, [160, 20])], seen);
    const answer = await createLLM({ provider, model: "m-1", apiKey: KEY, fetch }).generate({ ...ask, finished: allConnected });

    assert.equal(seen.length, 2, "two rounds, and no third once every box has its arrow");
    assert.deepEqual(answer.toolCalls.map((c) => c.name), ["add_rect", "add_rect", "connect"]);
    assert.deepEqual(answer.usage, { input: 260, output: 70 });
    const [key, conversation] = CARRIED_ON[provider](seen[0]!.body, round1);
    assert.deepEqual(seen[1]!.body[key], conversation);
    assert.deepEqual({ ...seen[1]!.body, [key]: null }, { ...seen[0]!.body, [key]: null }, "the rest of the request is unchanged");
    const { shapes } = toShapes(validateToolCalls(DRAW_TOOLS, answer.toolCalls).valid);
    assert.equal(shapes.filter((s) => s.type === "arrow").length, 1);
  });
}

test("rounds stop when the model stops calling tools, and after eight at most", async () => {
  const seen: Seen[] = [];
  const fetch = turns([replyWith("anthropic", BOXES, [1, 1]), replyWith("anthropic", [], [1, 1], "All drawn.")], seen);
  const answer = await createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch }).generate({ ...ask, finished: undefined });
  assert.equal(seen.length, 2);
  assert.equal(answer.toolCalls.length, 2);
  assert.equal(answer.text, "All drawn.");

  const endless: Seen[] = [];
  const capped = await createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch: turns([replyWith("anthropic", BOXES, [1, 1])], endless) }).generate({
    ...ask,
    finished: undefined,
  });
  assert.equal(endless.length, 8);
  assert.equal(capped.toolCalls.length, 16);
});

test("every round shares one deadline, so a slow model gets no new round once it has passed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const seen: Seen[] = [];
  const reply = turns([replyWith("anthropic", BOXES, [1, 1])], seen);
  // each answer takes 70 of the 120 seconds
  const slow = (async (url: string, init: RequestInit) => {
    t.mock.timers.tick(70_000);
    return reply(url, init);
  }) as Fetch;
  const answer = await createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch: slow }).generate({ ...ask, finished: undefined });
  assert.equal(seen.length, 2);
  assert.equal(answer.toolCalls.length, 4);
});

test("a later round that fails keeps what came before; a cancel is still a cancel", async () => {
  const seen: Seen[] = [];
  const failing = turns([replyWith("anthropic", BOXES, [1, 1]), { error: { message: "nope" } }], seen, [200, 400]);
  const kept = await createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch: failing }).generate({ ...ask, finished: allConnected });
  assert.equal(seen.length, 2);
  assert.deepEqual(kept.toolCalls.map((c) => c.name), ["add_rect", "add_rect"]);

  const controller = new AbortController();
  let calls = 0;
  const cancelling = (async (_url: string, init: RequestInit) => {
    if (++calls === 1) return new Response(JSON.stringify(replyWith("anthropic", BOXES, [1, 1])), { status: 200 });
    controller.abort();
    throw init.signal!.reason;
  }) as unknown as Fetch;
  const asked = createLLM({ provider: "anthropic", model: "m", apiKey: KEY, fetch: cancelling }).generate({ ...ask, finished: allConnected, signal: controller.signal });
  await assert.rejects(asked, (err: unknown) => err instanceof ProviderError && err.status === 499);
});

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
  const { shapes, dropped } = toShapes(validateToolCalls(DRAW_TOOLS, answer.toolCalls).valid);
  assert.equal(dropped, 0);
  assert.deepEqual(shapes.map((s) => s.type), ["rect", "rect", "arrow"]);
});

test("asked for a flow, the mock draws a flowchart with a loop back", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-large", apiKey: "x" }).generate({ ...ask, prompt: "a login flow" });
  const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
  const { shapes, dropped } = toShapes(valid);
  assert.equal(rejected + dropped, 0);
  const types = shapes.map((s) => s.type);
  assert.deepEqual(["circle", "rect", "arrow", "text"].map((t) => types.filter((x) => x === t).length), [2, 3, 5, 2]);
});

test("asked for an org chart or a mind map, the mock draws a tree", async () => {
  for (const [prompt, counts] of [["an org chart for a startup", [0, 7, 6]], ["a mind map of machine learning", [1, 9, 9]]] as const) {
    const answer = await createLLM({ provider: "mock", model: "mock-large", apiKey: "x" }).generate({ ...ask, prompt });
    const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
    const { shapes, dropped } = toShapes(valid);
    assert.equal(rejected + dropped, 0, prompt);
    const types = shapes.map((s) => s.type);
    assert.deepEqual(["circle", "rect", "line"].map((t) => types.filter((x) => x === t).length), counts, prompt);
  }
});

test("asked for a sequence, the mock draws a checkout with dashed lifelines and replies", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-large", apiKey: "x" }).generate({ ...ask, prompt: "a sequence diagram for checkout" });
  const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
  const { shapes, dropped } = toShapes(valid);
  assert.equal(rejected + dropped, 0);
  const of = (type: string) => shapes.filter((s) => s.type === type);
  assert.deepEqual(["rect", "line", "arrow", "text"].map((t) => of(t).length), [4, 4, 7, 7]);
  assert.deepEqual([of("line").filter((s) => s.data.dashed).length, of("arrow").filter((s) => s.data.dashed).length], [4, 3]);
});

test("mock-small ignores tools, like a model that cannot draw", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-small", apiKey: "x" }).generate(ask);
  assert.deepEqual(answer.toolCalls, []);
});
