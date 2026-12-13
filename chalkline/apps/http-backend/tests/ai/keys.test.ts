import { test } from "node:test";
import assert from "node:assert/strict";
import { unseal } from "../../src/ai/keys";
import { encryptKey } from "../../src/ai/vault";
import { ProviderError } from "../../src/ai/providers";

test("a stored key that no longer opens (AI_KEYS_SECRET changed) is a 400 naming it, never a 500", (t) => {
  t.mock.method(console, "warn", () => {});
  const row = { id: "key-1", label: "Work key", ...encryptKey("sk-test-0123456789", { userId: "user-a", keyId: "key-1" }) };
  assert.equal(unseal(row, "user-a"), "sk-test-0123456789");
  // opened as someone else's, it fails the same check a changed secret fails
  assert.throws(
    () => unseal(row, "user-b"),
    (err: unknown) => {
      assert.ok(err instanceof ProviderError);
      assert.equal(err.status, 400);
      assert.equal(err.message, "“Work key” can't be read any more - delete it in AI keys and add it again");
      return true;
    },
  );
});
