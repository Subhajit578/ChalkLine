import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLLM } from "../../src/ai/llm";
import { ProviderError, readEvents, type Fetch, type Provider } from "../../src/ai/providers";
import { ASK_SYSTEM } from "../../src/ai/prompts";
import type { StreamEvent } from "../../src/ai/types";

// each provider's documented stream format, answering with the same words (one character takes four bytes)
const ANSWER = "The flow starts at Start, then asks for a password. Café 🙂";
const fixture = (provider: string) => readFileSync(join(process.cwd(), "tests/ai/fixtures", `stream-${provider}.txt`), "utf8");
const ask = { system: ASK_SYSTEM, prompt: "What's on this board?", maxTokens: 1500 };

/** Text as a response body, `size` bytes at a time: small sizes split lines, "\r\n" pairs and characters. */
function body(text: string, size = 64): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += size) controller.enqueue(bytes.slice(i, i + size));
      controller.close();
    },
  });
}

const llmOn = (provider: Provider, fetch: Fetch) => createLLM({ provider, model: "a-model", apiKey: "k", baseUrl: "http://localhost:1234/v1", fetch });
const isStatus = (status: number) => (err: unknown) => err instanceof ProviderError && err.status === status;

for (const provider of ["anthropic", "openai", "gemini"] as const) {
  test(`${provider}: a streamed answer reads the same however its bytes are split, with LF or CRLF`, async () => {
    for (const ending of ["\n", "\r\n"]) {
      const text = fixture(provider).replace(/\n/g, ending);
      for (const size of [1, 2, 3, 5, 7, 64, 100_000]) {
        const pieces: string[] = [];
        const answer = await llmOn(provider, async () => new Response(body(text, size))).stream(ask, (t) => pieces.push(t));
        const how = `${JSON.stringify(ending)} in ${size}-byte pieces`;
        assert.equal(answer.text, ANSWER, how);
        assert.equal(pieces.join(""), ANSWER, how);
        assert.ok(pieces.length > 1, how);
        assert.deepEqual(answer.usage, { input: 25, output: 15 }, how);
      }
    }
  });
}

test("each provider is asked to stream: a flag, the token counts from OpenAI itself, Gemini's stream address", async () => {
  const seen: Record<string, { url: string; body: Record<string, unknown> }> = {};
  for (const provider of ["anthropic", "openai", "openai-compatible", "gemini"] as const) {
    const recorded = provider === "openai-compatible" ? "openai" : provider;
    await llmOn(provider, async (url, init) => {
      seen[provider] = { url: String(url), body: JSON.parse(String(init?.body)) };
      return new Response(body(fixture(recorded)));
    }).stream(ask, () => {});
  }
  assert.equal(seen.anthropic!.body.stream, true);
  assert.deepEqual([seen.openai!.body.stream, seen.openai!.body.stream_options], [true, { include_usage: true }]);
  assert.deepEqual([seen["openai-compatible"]!.body.stream, seen["openai-compatible"]!.body.stream_options], [true, undefined]);
  assert.match(seen.gemini!.url, /\/models\/a-model:streamGenerateContent\?alt=sse$/);
  assert.equal(seen.gemini!.body.stream, undefined);
});

test("an answer cut off by the token limit is a 422, as when it isn't streamed", async () => {
  const cut = { anthropic: ['"end_turn"', '"max_tokens"'], openai: ['"finish_reason":"stop"', '"finish_reason":"length"'], gemini: ['"STOP"', '"MAX_TOKENS"'] };
  for (const [provider, [from, to]] of Object.entries(cut) as [Provider, string[]][]) {
    const text = fixture(provider).replace(from!, to!);
    await assert.rejects(llmOn(provider, async () => new Response(body(text))).stream(ask, () => {}), isStatus(422), provider);
  }
});

test("a stream that stops before its end, or reports an error partway, is a 502 in plain words", async () => {
  const unfinished = fixture("anthropic").replace(/event: message_stop[^]*$/, "");
  await assert.rejects(llmOn("anthropic", async () => new Response(body(unfinished))).stream(ask, () => {}), {
    message: "Anthropic stopped answering partway - try again",
    status: 502,
  });
  const failed = fixture("anthropic").replace(
    "event: content_block_stop",
    'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\nevent: content_block_stop'
  );
  await assert.rejects(llmOn("anthropic", async () => new Response(body(failed))).stream(ask, () => {}), isStatus(502));
});

test("a server error before anything arrives is retried once", async () => {
  let calls = 0;
  const llm = llmOn("anthropic", async () => (++calls === 1 ? new Response("busy", { status: 503 }) : new Response(body(fixture("anthropic")))));
  assert.equal((await llm.stream(ask, () => {})).text, ANSWER);
  assert.equal(calls, 2);
});

test("a refused key is the same plain error as when the answer isn't streamed", async () => {
  await assert.rejects(llmOn("openai", async () => new Response("{}", { status: 401 })).stream(ask, () => {}), {
    message: "That key was refused by OpenAI - check it was copied whole and hasn't been revoked",
    status: 400,
  });
});

test("a cancel partway is a 499, after the pieces that came first", async () => {
  const text = fixture("anthropic");
  const firstPiece = text.slice(0, text.indexOf("event: content_block_delta", text.indexOf("event: content_block_delta") + 1));
  const controller = new AbortController();
  const llm = llmOn("anthropic", async (_url, init) => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(firstPiece));
        // a real fetch's body fails like this when its signal is aborted; the rest never comes
        init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
      },
    });
    return new Response(stream);
  });
  const pieces: string[] = [];
  const stopping = llm.stream({ ...ask, signal: controller.signal }, (t) => {
    pieces.push(t);
    controller.abort();
  });
  await assert.rejects(stopping, isStatus(499));
  assert.deepEqual(pieces, ["The flow starts at "]);
});

test("server-sent events: comments skipped, data lines joined, the last event kept without a blank line after it", async () => {
  const events: StreamEvent[] = [];
  await readEvents(body(": keep-alive\r\n\r\nevent: a\ndata: one\ndata:two\n\n\ndata: three", 1), (e) => events.push(e));
  assert.deepEqual(events, [{ event: "a", data: "one\ntwo" }, { data: "three" }]);
});

test("the mock streams its answer a word at a time, and stops when cancelled", async () => {
  const mock = createLLM({ provider: "mock", model: "mock-large", apiKey: "x" });
  const request = { ...ask, prompt: '<board>\nBoxes:\nn1 "Start" (circle)\nn2 "End" (circle)\n</board>\n\nQuestion: ?' };
  const pieces: string[] = [];
  const answer = await mock.stream(request, (t) => pieces.push(t));
  assert.equal(answer.text, "This board has 2 boxes: Start, End.");
  assert.equal(pieces.join(""), answer.text);
  assert.ok(pieces.length > 1);
  const controller = new AbortController();
  await assert.rejects(mock.stream({ ...request, signal: controller.signal }, () => controller.abort()), isStatus(499));
});
