import { test } from "node:test";
import assert from "node:assert/strict";
import { isProvider, listModels, MOCK_VALID_KEY, ProviderError } from "../../src/ai/providers";

test("the mock provider accepts its key and lists models", async () => {
  assert.deepEqual(await listModels("mock", MOCK_VALID_KEY), ["mock-large", "mock-small"]);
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
