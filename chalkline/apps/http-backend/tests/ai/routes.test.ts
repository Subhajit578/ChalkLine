import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Response } from "express";
import { ProviderError } from "../../src/ai/providers";
import { nothingDone, run } from "../../src/ai/routes";

/** Enough of an Express response for run(): it can close, and it records any reply. */
function fakeResponse() {
  const replies: unknown[] = [];
  const res = Object.assign(new EventEmitter(), {
    writableFinished: false,
    status: (code: number) => ({ send: (body: unknown) => replies.push({ code, body }) }),
  });
  return { res: res as unknown as Response, replies };
}

test("a browser that hangs up aborts the provider call, and nothing is answered or logged", async () => {
  const { res, replies } = fakeResponse();
  const logged: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  let seen: AbortSignal | undefined;
  try {
    await run(res, "draw that", (signal) => {
      seen = signal;
      setTimeout(() => res.emit("close"), 5);
      // what send() does when its signal is aborted mid-call
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new ProviderError("The request was cancelled", 499))));
    });
  } finally {
    console.error = original;
  }
  assert.equal(seen?.aborted, true);
  assert.deepEqual(replies, []);
  assert.deepEqual(logged, []);
});

test("a provider refusal reaches the browser as its own status and words", async () => {
  const { res, replies } = fakeResponse();
  await run(res, "draw that", async () => {
    throw new ProviderError("That key was refused by OpenAI - it may have been revoked", 400);
  });
  assert.deepEqual(replies, [{ code: 400, body: { message: "That key was refused by OpenAI - it may have been revoked" } }]);
});

test("the model's own sentence is cut by character, never through an emoji", () => {
  const said = nothingDone(`${"a".repeat(299)}😀 and more`, "fallback");
  assert.ok(said.includes("😀…"), said);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(said), "no lone half of a surrogate pair");
  assert.equal(nothingDone("  ", "fallback"), "fallback");
});
