import { test } from "node:test";
import assert from "node:assert/strict";
import { foundLink, MAX_FOUND, readFound } from "../../draw/found.ts";

const hashOf = (link: string) => link.slice(link.indexOf("#"));

test("a link reads back to the same shapes, whatever is in their ids", () => {
  const ids = ["3f2b9c1e-8a4d-4e0b-9c7a-1d2e3f4a5b6c", "0193a7c2-gen:12", "a,b", "50% off", "#find=x", "naïve ✓", " "];
  const link = foundLink("k3J9xQ", ids);
  assert.ok(link.startsWith("/canvas/k3J9xQ#find="));
  assert.deepEqual(readFound(hashOf(link)), ids);
  // nothing in it but letters, digits and escapes, so it survives being copied around
  assert.match(hashOf(link), /^#find=[A-Za-z0-9\-_.!~*'()%,]+$/);
});

test("a link names at most 40 shapes, and a board with none found is the board's own address", () => {
  const many = Array.from({ length: 55 }, (_, i) => `shape-${i}`);
  assert.deepEqual(readFound(hashOf(foundLink("abc", many))), many.slice(0, MAX_FOUND));
  assert.equal(foundLink("abc", []), "/canvas/abc");
});

test("an address that names no shapes it could mean reads as nothing", () => {
  const long = "x".repeat(101);
  const tooMany = Array.from({ length: 41 }, (_, i) => `s${i}`).join(",");
  for (const hash of ["", "#", "#find", "#find=", "#find=a,,b", "#find=,", "#FIND=a", "#other=a", "find=a", `#find=${long}`, `#find=${tooMany}`, "#find=%", "#find=%E0%A4%A", "#find=a,%zz"]) {
    assert.equal(readFound(hash), null, hash);
  }
  assert.deepEqual(readFound(`#find=${"x".repeat(100)}`), ["x".repeat(100)]);
});
