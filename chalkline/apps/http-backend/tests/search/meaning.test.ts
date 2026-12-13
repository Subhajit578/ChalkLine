import { test } from "node:test";
import assert from "node:assert/strict";
import { EMBED_DIMS, EMBED_MODELS } from "../../src/ai/providers";
import { FLOORS, overFloor, vectorLiteral } from "../../src/search/meaning";

test("vectorLiteral: a vector is written as pgvector reads it, and anything else never reaches the SQL", () => {
  const vector = Array.from({ length: EMBED_DIMS }, (_, i) => (i === 0 ? 0.1 : i === 1 ? -2 : 0));
  const literal = vectorLiteral(vector);
  assert.ok(literal.startsWith("[0.1,-2,0,0,") && literal.endsWith(",0]"));
  assert.deepEqual(JSON.parse(literal), vector);
  // tiny and huge numbers stay numbers pgvector can read
  assert.match(vectorLiteral([1e-7, 1.5e21, ...vector.slice(2)]), /^\[1e-7,1\.5e\+21,/);
  for (const bad of [vector.slice(1), [...vector, 0], [], [NaN, ...vector.slice(1)], [Infinity, ...vector.slice(1)], ["0'); DROP TABLE x; --", ...vector.slice(1)], [null, ...vector.slice(1)], "[0,0]", null]) {
    assert.throws(() => vectorLiteral(bad as number[]), /not a vector/);
  }
});

test("overFloor: pieces under a model's floor are no match, and a model without a floor matches nothing", () => {
  const rows = [{ id: 1, similarity: 0.9 }, { id: 2, similarity: 0.25 }, { id: 3, similarity: 0.2499 }, { id: 4, similarity: NaN }, { id: 5, similarity: -0.3 }];
  assert.deepEqual(overFloor(rows, "mock:mock-embed").map((r) => r.id), [1, 2]);
  assert.deepEqual(overFloor(rows, "someone:new-model"), []);
  // every model search embeds with has a floor
  for (const [provider, model] of Object.entries(EMBED_MODELS)) assert.equal(typeof FLOORS[`${provider}:${model}`], "number", provider);
});
