import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptKey, encryptKey } from "../../src/ai/vault";

const owner = { userId: "user-a", keyId: "key-1" };
const secret = "sk-test-0123456789abcdefghijklmnop";

test("a sealed key opens again for its owner and row", () => {
  assert.equal(decryptKey(encryptKey(secret, owner), owner), secret);
});

test("the same key sealed twice looks different (fresh IV)", () => {
  const a = encryptKey(secret, owner);
  const b = encryptKey(secret, owner);
  assert.notDeepEqual(a.ciphertext, b.ciphertext);
  assert.notDeepEqual(a.iv, b.iv);
});

test("a tampered ciphertext or tag is refused", () => {
  const sealed = encryptKey(secret, owner);
  const flipped = Buffer.from(sealed.ciphertext);
  flipped[0] = flipped[0]! ^ 1;
  assert.throws(() => decryptKey({ ...sealed, ciphertext: new Uint8Array(flipped) }, owner));
  const tag = Buffer.from(sealed.authTag);
  tag[0] = tag[0]! ^ 1;
  assert.throws(() => decryptKey({ ...sealed, authTag: new Uint8Array(tag) }, owner));
});

test("a ciphertext copied to another user or row does not open", () => {
  const sealed = encryptKey(secret, owner);
  assert.throws(() => decryptKey(sealed, { userId: "user-b", keyId: "key-1" }));
  assert.throws(() => decryptKey(sealed, { userId: "user-a", keyId: "key-2" }));
});

test("an unknown key version is refused", () => {
  assert.throws(() => decryptKey({ ...encryptKey(secret, owner), keyVersion: 2 }, owner));
});
