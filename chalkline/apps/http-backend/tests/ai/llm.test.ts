import { test } from "node:test";
import assert from "node:assert/strict";
import { createLLM, validateToolCalls, withoutImages } from "../../src/ai/llm";
import { EMBED_DIMS, EMBED_MODELS, ProviderError, send, type Fetch, type Provider } from "../../src/ai/providers";
import { mockEmbed } from "../../src/ai/adapters/mock";
import { THINKING_ROOM } from "../../src/ai/types";
import { geminiSchema } from "../../src/ai/adapters/gemini";
import { allConnected, DRAW_TOOLS, NOTE_TOOLS, toShapes } from "../../src/ai/drawTools";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { join } from "node:path";
import { BoardDigestSchema } from "@repo/common/types";
import { boardText } from "../../src/ai/boardText";
import { readDimensions, sniffImageType } from "../../src/imageSize";
import { ASK_SYSTEM, CRITIQUE_SYSTEM, SUMMARY_SYSTEM, askPrompt } from "../../src/ai/prompts";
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
  assert.equal(await budget("gemini", "gemini-pro-latest"), 500 + THINKING_ROOM);
  assert.equal(await budget("gemini", "gemini-2.0-flash"), 500);
});

test("Gemini 3 and later are asked to think little; earlier ones, which refuse a level, aren't", async () => {
  const thinking = async (model: string) => {
    const seen: Seen[] = [];
    await createLLM({ provider: "gemini", model, apiKey: KEY, fetch: fakeFetch(REPLIES.gemini.tools, 200, seen) }).generate(ask);
    return seen[0]!.body.generationConfig.thinkingConfig;
  };
  assert.deepEqual(await thinking("gemini-3.6-flash"), { thinkingLevel: "low" });
  assert.deepEqual(await thinking("gemini-4-hydrogen"), { thinkingLevel: "low" });
  assert.deepEqual(await thinking("gemini-flash-latest"), { thinkingLevel: "low" });
  assert.equal(await thinking("gemini-2.5-flash"), undefined);
  assert.equal(await thinking("gemini-2.0-flash"), undefined);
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
  // cached, tools and all: every round and every Draw re-sends the same few thousand tokens
  assert.deepEqual(bodies.anthropic.body.system, [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }]);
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

test("a field sent as JSON text is read as JSON, through the same schema; other text is still refused", async () => {
  // Claude's brainstorm: the whole { groups } object, as text, inside groups
  const llm = createLLM({ provider: "anthropic", model: "m-1", apiKey: KEY, fetch: fakeFetch(anthropicReplies.notesAsText) });
  const answer = await llm.generate({ ...ask, tools: NOTE_TOOLS });
  assert.equal(typeof (answer.toolCalls[0]!.args as { groups: unknown }).groups, "string");
  const { valid, rejected } = validateToolCalls(NOTE_TOOLS, answer.toolCalls);
  assert.equal(rejected, 0);
  const groups = (valid[0]!.args as { groups: { title?: string; notes: string[] }[] }).groups;
  assert.deepEqual(groups.map((g) => [g.title, g.notes.length]), [["Flow Gaps", 5], ["Security", 4], ["UX/Process", 4]]);

  const kept = (groups: unknown) => validateToolCalls(NOTE_TOOLS, [{ name: "sticky_notes", args: { groups } }]).valid.length;
  assert.equal(kept(JSON.stringify([{ notes: ["Rate-limit logins"] }])), 1);
  assert.equal(kept("Flow gaps: no retry limit"), 0);
  assert.equal(kept('{"themes": [{ "notes": ["x"] }]}'), 0);
  assert.equal(kept('[{ "notes": "not a list" }]'), 0);
  // a call that was fine is left as it is, text that looks like JSON included
  assert.deepEqual(validateToolCalls(DRAW_TOOLS, [{ name: "add_text", args: { x: 1, y: 2, text: "[1]", color: "ink" } }]).valid[0]!.args, { x: 1, y: 2, text: "[1]", color: "ink" });
});

test("a list's one item sent at the top level, beside the broken list, is put back as its item", async () => {
  // Claude's wireframe: screens is a scrap of its own markup, and the one screen's fields sit beside it
  const llm = createLLM({ provider: "anthropic", model: "m-1", apiKey: KEY, fetch: fakeFetch(anthropicReplies.wireframeSpilled) });
  const answer = await llm.generate({ ...ask, tools: DRAW_TOOLS });
  const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
  assert.equal(rejected, 0);
  const args = valid[0]!.args as { device: string; screens: { id?: string; title: string; header: string; nav: string[]; body: unknown[] }[] };
  assert.deepEqual(Object.keys(args).sort(), ["device", "screens"]);
  assert.equal(args.device, "desktop");
  assert.deepEqual(args.screens.map((s) => [s.id, s.title, s.header, s.nav.length, s.body.length]), [[undefined, "Dashboard", "ShopAdmin", 5, 8]]);
  assert.ok(toShapes(valid).shapes.length > 10);

  const kept = (tools: Parameters<typeof validateToolCalls>[0], args: unknown) => validateToolCalls(tools, [{ name: tools[0]!.name, args }]).valid;
  const notes = DRAW_TOOLS.filter((t) => t.name === "sticky_notes");
  assert.deepEqual((kept(notes, { title: "Risks", notes: ["No retry limit"] })[0]!.args as { groups: unknown }).groups, [{ title: "Risks", notes: ["No retry limit"] }]);
  const flow = DRAW_TOOLS.filter((t) => t.name === "flowchart");
  const nodes = [{ id: "a", label: "Paid?" }, { id: "b", label: "Ship" }];
  assert.deepEqual(kept(flow, { nodes, edges: "<parameter", from: "a", to: "b", label: "Yes" })[0]!.args, { nodes, edges: [{ from: "a", to: "b", label: "Yes" }] }, "a list that came whole is left alone");
  assert.equal(kept(DRAW_TOOLS.filter((t) => t.name === "wireframe"), { screens: '\n<parameter name="id">dashboard' }).length, 0, "nothing beside it, nothing to put back");
  // through .optional(), .default() and a pipe; a field the top level has too stays there
  const step = z.object({ name: z.string(), title: z.string().optional() });
  const plan = (steps: z.ZodType) => [{ name: "plan", description: "", schema: z.object({ title: z.string().optional(), steps }).transform((v) => v) }];
  assert.deepEqual(kept(plan(z.array(step).min(1).optional()), { steps: "<parameter", name: "Ship", title: "Launch" })[0]!.args, { title: "Launch", steps: [{ name: "Ship" }] });
  assert.deepEqual(kept(plan(z.array(step).min(1).default([{ name: "x" }])), { steps: [], name: "Ship" })[0]!.args, { steps: [{ name: "Ship" }] });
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

test("asked about a board, the mock names its boxes and its images, so a test can tell it read them", async () => {
  const digest = BoardDigestSchema.parse(JSON.parse(readFileSync(join(process.cwd(), "../web/tests/draw/fixtures/digest.json"), "utf8")));
  const ask = async (descriptions?: Map<string, string>) => {
    const request = { system: ASK_SYSTEM, prompt: askPrompt(boardText(digest, descriptions), [], "What's on this board?"), maxTokens: 1500 };
    return createLLM({ provider: "mock", model: "mock-large", apiKey: "x" }).generate(request);
  };
  const answer = await ask();
  const boxes = "This board has 9 boxes: Valid?, Start, Enter password, Signed in, End, Checkout, Cart, Pay, Done.";
  assert.equal(answer.text, `${boxes} Images: (not described)`);
  assert.equal((await ask(new Map([["ab".repeat(32), "A photo."]]))).text, `${boxes} Images: A photo.`);
  assert.deepEqual(answer.toolCalls, []);
});

test("asked for a summary or a critique, the mock says what reached it: the boxes, or what checking found", async () => {
  const board = '<board>\nBoxes:\nn1 "Start" (circle)\nn2 "End" (circle)\n</board>';
  const mock = createLLM({ provider: "mock", model: "mock-large", apiKey: "x" });
  const summary = await mock.generate({ system: SUMMARY_SYSTEM, prompt: askPrompt(board, [], "Summarise this board"), maxTokens: 1500 });
  assert.equal(summary.text, "This board shows Start, End.");
  const found = ["An arrow from n1 points at nothing.", "n2 isn't connected to anything."];
  const critique = await mock.generate({ system: CRITIQUE_SYSTEM, prompt: askPrompt(board, [], "Critique this board", found), maxTokens: 1500 });
  assert.equal(critique.text, "Checking the board found:\n- An arrow from n1 points at nothing.\n- n2 isn't connected to anything.");
});

test("mock-small ignores tools, like a model that cannot draw", async () => {
  const answer = await createLLM({ provider: "mock", model: "mock-small", apiKey: "x" }).generate(ask);
  assert.deepEqual(answer.toolCalls, []);
});

// making images: the fixtures' image replies are shaped from each provider's docs (2026-12-13), not recorded
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const refusedWith = (pattern: RegExp, status: number) => (err: unknown) => {
  assert.ok(err instanceof ProviderError);
  assert.match(err.message, pattern);
  assert.equal(err.status, status);
  return true;
};

test("openai: a GPT Image model is asked for one 1024 WebP and answers in base64; DALL·E is asked for base64", async () => {
  const seen: Seen[] = [];
  const made = await createLLM({ provider: "openai", model: "gpt-image-1.5", apiKey: KEY, fetch: fakeFetch(openaiReplies.image, 200, seen) }).image({ prompt: "a red bicycle" });
  assert.equal(made.base64, PNG_1PX);
  assert.match(seen[0]!.url, /\/v1\/images\/generations$/);
  assert.deepEqual(seen[0]!.body, { model: "gpt-image-1.5", prompt: "a red bicycle", n: 1, size: "1024x1024", output_format: "webp" });
  await createLLM({ provider: "openai", model: "dall-e-3", apiKey: KEY, fetch: fakeFetch(openaiReplies.image, 200, seen) }).image({ prompt: "x" });
  assert.equal(seen[1]!.body.response_format, "b64_json");
  assert.equal(seen[1]!.body.output_format, undefined);
});

test("openai: a safety refusal and a reply without an image are each said plainly", async () => {
  const refused = { error: { code: "moderation_blocked", message: "Your request was rejected by the safety system." } };
  const image = (reply: unknown, status = 200) => createLLM({ provider: "openai", model: "gpt-image-1.5", apiKey: KEY, fetch: fakeFetch(reply, status) }).image({ prompt: "x" });
  await assert.rejects(image(refused, 400), refusedWith(/safety rules blocked it/, 422));
  await assert.rejects(image({ data: [] }), refusedWith(/sent no image/, 422));
  // any other 400 is still about the model chosen
  await assert.rejects(image({ error: { code: "invalid_value" } }, 400), refusedWith(/check the model/, 400));
});

test("gemini: asked for an image as well as text, its image part is the answer; a block is said plainly", async () => {
  const seen: Seen[] = [];
  const llm = (reply: unknown) => createLLM({ provider: "gemini", model: "gemini-2.5-flash-image", apiKey: KEY, fetch: fakeFetch(reply, 200, seen) });
  assert.equal((await llm(geminiReplies.image).image({ prompt: "a red bicycle" })).base64, PNG_1PX);
  assert.match(seen[0]!.url, /models\/gemini-2\.5-flash-image:generateContent$/);
  assert.deepEqual(seen[0]!.body.generationConfig, { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "1:1" } });
  await assert.rejects(llm(geminiReplies.imageBlocked).image({ prompt: "x" }), refusedWith(/safety rules blocked it/, 422));
  await assert.rejects(llm({ candidates: [{ content: { parts: [{ text: "I can't." }] }, finishReason: "STOP" }] }).image({ prompt: "x" }), refusedWith(/sent no image/, 422));
});

test("anthropic can't make images, and says so before any call", async () => {
  const seen: Seen[] = [];
  await assert.rejects(
    createLLM({ provider: "anthropic", model: "claude-opus-5-5", apiKey: KEY, fetch: fakeFetch({}, 200, seen) }).image({ prompt: "x" }),
    refusedWith(/can't make images/, 400),
  );
  assert.equal(seen.length, 0);
});

test("the mock makes a 512-pixel PNG, its own for each prompt", async () => {
  const mock = createLLM({ provider: "mock", model: "mock-image", apiKey: "" });
  const [a, b] = await Promise.all([mock.image({ prompt: "a red fox" }), mock.image({ prompt: "a red hen" })]);
  const bytes = Buffer.from(a.base64, "base64");
  assert.deepEqual(readDimensions(bytes), { width: 512, height: 512 });
  assert.equal(sniffImageType(bytes), "image/png");
  assert.notEqual(a.base64, b.base64);
});

// embeddings: the fixtures' embed replies are shaped from each provider's docs (2026-12-13), not recorded. They hold
// each vector as LAST_REPLY writes it, "<768 numbers>", so a recorded reply can be pasted in as it is
/** A recorded reply with its vectors put back: the nth one starts with n, so the order they come back in shows. */
function withVectors(reply: unknown, length?: number): any {
  let n = 0;
  const fill = (value: unknown): unknown => {
    const size = typeof value === "string" ? /^<(\d+) numbers>$/.exec(value)?.[1] : undefined;
    if (size) return Array.from({ length: length ?? Number(size) }, (_, i) => (i === 0 ? ++n : 0.5));
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
    return value;
  };
  return fill(reply);
}
const pieces = { inputs: [{ title: "Roadmap", text: "Rate limiting" }, { text: "Token bucket" }], kind: "document" as const };
const embedder = (provider: "openai" | "gemini", reply: unknown, status = 200, seen: Seen[] = []) =>
  createLLM({ provider, model: EMBED_MODELS[provider]!, apiKey: KEY, fetch: fakeFetch(reply, status, seen) });

test("openai: pieces are embedded under their board's name, a question as typed, and vectors come back in the inputs' order", async () => {
  const seen: Seen[] = [];
  const vectors = await embedder("openai", withVectors(openaiReplies.embed), 200, seen).embed(pieces);
  assert.match(seen[0]!.url, /\/v1\/embeddings$/);
  assert.deepEqual(seen[0]!.body, { model: "text-embedding-3-small", input: ["Roadmap\n\nRate limiting", "Token bucket"], dimensions: 768, encoding_format: "float" });
  assert.ok(JSON.stringify(seen[0]!.headers).includes(KEY) && !seen[0]!.url.includes(KEY));
  // the reply lists input 1 before input 0
  assert.deepEqual(vectors.map((v) => [v.length, v[0]]), [[768, 2], [768, 1]]);
  await embedder("openai", withVectors({ data: [openaiReplies.embed.data[0]] }), 200, seen).embed({ inputs: [{ title: "ignored", text: "how do we throttle?" }], kind: "query" });
  assert.deepEqual(seen[1]!.body.input, ["how do we throttle?"]);
});

test("gemini: one request a text, the task written into it, each asked for 768 numbers", async () => {
  const seen: Seen[] = [];
  const vectors = await embedder("gemini", withVectors(geminiReplies.embed), 200, seen).embed(pieces);
  assert.match(seen[0]!.url, /models\/gemini-embedding-2:batchEmbedContents$/);
  assert.equal(seen[0]!.headers["x-goog-api-key"], KEY);
  assert.deepEqual(seen[0]!.body, {
    requests: [
      { model: "models/gemini-embedding-2", content: { parts: [{ text: "title: Roadmap | text: Rate limiting" }] }, output_dimensionality: 768 },
      { model: "models/gemini-embedding-2", content: { parts: [{ text: "title: none | text: Token bucket" }] }, output_dimensionality: 768 },
    ],
  });
  assert.deepEqual(vectors.map((v) => [v.length, v[0]]), [[768, 1], [768, 2]]);
  await embedder("gemini", withVectors({ embeddings: [geminiReplies.embed.embeddings[0]] }), 200, seen).embed({ inputs: [{ text: "how do we throttle?" }], kind: "query" });
  assert.deepEqual(seen[1]!.body.requests[0].content, { parts: [{ text: "task: search result | query: how do we throttle?" }] });
});

test("embed: a reply that isn't one whole vector an input is refused, and a longer vector is cut to size", async () => {
  const unreadable = refusedWith(/could not read/, 502);
  for (const provider of ["openai", "gemini"] as const) {
    const reply = withVectors(REPLIES[provider].embed);
    const first = provider === "openai" ? reply.data[0] : reply.embeddings[0];
    const vector: unknown[] = provider === "openai" ? first.embedding : first.values;
    const embed = (r: unknown) => embedder(provider, r).embed(pieces);
    // too few vectors
    await assert.rejects(embedder(provider, reply).embed({ ...pieces, inputs: [...pieces.inputs, { text: "a third" }] }), unreadable);
    // a number short, then not a number at all (JSON has no NaN: a broken reply carries null or words)
    vector.pop();
    await assert.rejects(embed(reply), unreadable);
    vector.push(null);
    await assert.rejects(embed(reply), unreadable);
    vector.splice(-1, 1, "0.5");
    await assert.rejects(embed(reply), unreadable);
    // a number no 4-byte float holds would fail the write that stores it
    vector.splice(-1, 1, 1e300);
    await assert.rejects(embed(reply), unreadable);
    // nothing but zeros points nowhere
    vector.fill(0);
    await assert.rejects(embed(reply), unreadable);
    for (const broken of [{}, { data: "none", embeddings: "none" }, { data: [{}, {}], embeddings: [{}, {}] }, null]) await assert.rejects(embed(broken), unreadable);
    // the size option ignored: the opening 768 numbers are the vector
    const long = await embed(withVectors(REPLIES[provider].embed, 3072));
    assert.deepEqual(long.map((v) => v.length), [768, 768]);
  }
});

test("embed: a refused or rate-limited key says so, and a request turned down doesn't blame a model nobody chose", async () => {
  const embed = (status: number) => embedder("openai", { error: { message: `bad ${KEY}` } }, status).embed(pieces);
  await assert.rejects(embed(401), refusedWith(/That key was refused by OpenAI/, 400));
  await assert.rejects(embed(429), refusedWith(/OpenAI is rate limiting this key/, 429));
  await assert.rejects(embed(404), refusedWith(/may not be allowed to use text-embedding-3-small$/, 400));
  await assert.rejects(embedder("gemini", {}, 400).embed(pieces), refusedWith(/Gemini rejected the request - this key may not be allowed to use gemini-embedding-2/, 400));
});

test("embed: a provider with no embedding model is refused before any call", async () => {
  assert.deepEqual(Object.keys(EMBED_MODELS).sort(), ["gemini", "mock", "openai"]);
  for (const provider of ["anthropic", "openai-compatible"] as const) {
    const seen: Seen[] = [];
    const llm = createLLM({ provider, model: "any", apiKey: KEY, baseUrl: "http://localhost:11434/v1", fetch: fakeFetch({}, 200, seen) });
    await assert.rejects(llm.embed(pieces), refusedWith(/no model for searching by meaning/, 400));
    assert.equal(seen.length, 0);
  }
});

test("withoutImages: a vector is kept as its length, a short list of numbers as it is", () => {
  const vector = Array.from({ length: 768 }, () => 0.25);
  assert.deepEqual(withoutImages({ data: [{ index: 0, embedding: vector }], box: [1, 2, 3, 4] }), { data: [{ index: 0, embedding: "<768 numbers>" }], box: [1, 2, 3, 4] });
});

test("the mock embeds by the words a text shares: the same text the same vector, a stand-in close, a stranger far", async () => {
  const cosine = (a: number[], b: number[]) => a.reduce((sum, x, i) => sum + x * b[i]!, 0) / (Math.hypot(...a) * Math.hypot(...b));
  const embed = (...texts: string[]) => mockEmbed(texts, EMBED_DIMS);
  const [limiting, again, throttling, zebra, piece, signIn] = embed("Rate limiting", "rate  LIMITING!", "throttling", "Zebra migration plan", "Rate limiting q1 Token bucket, 100 requests a minute", "Sign in with a password");
  assert.equal(limiting!.length, EMBED_DIMS);
  assert.deepEqual(limiting, again);
  assert.deepEqual(throttling, limiting);
  assert.ok(Math.abs(cosine(limiting!, zebra!)) < 0.15);
  // nine words holding the two searched for: over search's floor of 0.25 for the mock
  assert.ok(cosine(throttling!, piece!) > 0.4);
  assert.ok(cosine(embed("login")[0]!, signIn!) > 0.4);
  // through createLLM it is the same vector, whatever the title
  const llm = createLLM({ provider: "mock", model: EMBED_MODELS.mock!, apiKey: "" });
  assert.deepEqual(await llm.embed({ inputs: [{ title: "Any board", text: "Rate limiting" }], kind: "document" }), [limiting]);
  // a question marked ⚠ is turned away, a piece of a board never
  await assert.rejects(llm.embed({ inputs: [{ text: "quota ⚠" }], kind: "query" }), refusedWith(/Mock is rate limiting this key/, 429));
  assert.equal((await llm.embed({ inputs: [{ text: "quota ⚠" }], kind: "document" })).length, 1);
  // no words is still a direction, so its likeness to anything is a number
  assert.ok(embed("?!")[0]!.some((n) => n !== 0));
  // texts with no word in common stay under the floor, short or long: 400 pairs of made-up words and sentences
  let seed = 7;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const text = (words: number, tag: string) => Array.from({ length: words }, () => `${tag}${Math.floor(random() * 1e9).toString(36)}`).join(" ");
  let highest = 0;
  for (let i = 0; i < 400; i++) {
    const [a, b] = embed(text(1 + Math.floor(random() * (i % 2 ? 3 : 60)), "a"), text(1 + Math.floor(random() * (i % 4 < 2 ? 3 : 200)), "b"));
    highest = Math.max(highest, cosine(a!, b!));
  }
  assert.ok(highest < 0.25, `two texts with no word in common scored ${highest}`);
});
