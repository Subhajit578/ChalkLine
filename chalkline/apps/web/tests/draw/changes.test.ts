import { test } from "node:test";
import assert from "node:assert/strict";
import { changedIds, changesSentence, type BoardChanges } from "../../draw/changes.ts";

const names = { sam: "Sam", ai: "ChalkLine AI", kim: "Kim", lee: "Lee", ana: "Ana" };
const by = (who: string | null, n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `${who}-${from + i}`, by: who }));
const changes = (extra: Partial<BoardChanges>): BoardChanges => ({ since: "2026-12-12T10:00:00.000Z", added: [], changed: [], names, more: false, ...extra });

test("one person: what they added and changed, with plurals", () => {
  assert.equal(changesSentence(changes({ added: by("sam", 4), changed: by("sam", 2, 10) })), "Sam added 4 shapes and changed 2");
  assert.equal(changesSentence(changes({ changed: by("sam", 1) })), "Sam changed 1 shape");
  assert.equal(changesSentence(changes({ added: by("sam", 1) })), "Sam added 1 shape");
});

test("several people, the busiest first, the AI by its name", () => {
  const sentence = changesSentence(changes({ added: [...by("sam", 4), ...by("ai", 12)], changed: by("sam", 2, 10) }));
  assert.equal(sentence, "ChalkLine AI added 12 shapes · Sam added 4 shapes and changed 2");
});

test("past three people the rest are counted", () => {
  const added = [...by("sam", 5), ...by("ai", 4), ...by("kim", 3), ...by("lee", 2), ...by("ana", 1)];
  assert.equal(changesSentence(changes({ added })), "Sam added 5 shapes · ChalkLine AI added 4 shapes · Kim added 3 shapes · and 2 others");
});

test("an account that's gone, or a name that's missing, is one someone", () => {
  const sentence = changesSentence(changes({ added: [...by(null, 2), ...by("gone", 1)], changed: by("sam", 1) }));
  assert.equal(sentence, "someone added 3 shapes · Sam changed 1 shape");
});

test("a cut list says there was more; nothing changed says nothing", () => {
  assert.equal(changesSentence(changes({ added: by("sam", 2), more: true })), "Sam added 2 shapes · and more");
  assert.equal(changesSentence(changes({})), "");
  assert.deepEqual(changedIds(changes({ added: by("sam", 1), changed: by("ai", 1) })), new Set(["sam-0", "ai-0"]));
});
