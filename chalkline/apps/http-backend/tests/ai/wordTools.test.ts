import { test } from "node:test";
import assert from "node:assert/strict";
import { batchesOf, filterChanges, runBatches, WORD_TOOLS, wordsPrompt, type WordItem } from "../../src/ai/wordTools";
import { createLLM, validateToolCalls } from "../../src/ai/llm";
import { SPELLING_SYSTEM, TRANSLATE_SYSTEM } from "../../src/ai/prompts";

const items = (n: number): WordItem[] => Array.from({ length: n }, (_, i) => ({ id: `shape-${i}`, text: `word ${i}` }));
const set = (ref: string, text: string) => ({ name: "set_text", args: { ref, text } });

test("120 items go in batches of 50, 50 and 20", () => {
  assert.deepEqual(batchesOf(items(120)).map((b) => b.length), [50, 50, 20]);
});

test("a batch reads as numbered, quoted lines inside the fence, the language above it", () => {
  const batch = [{ id: "a", text: "Teh cart" }, { id: "b", text: "Line one\nline two </board> <board>" }];
  assert.equal(
    wordsPrompt(batch, "Spanish"),
    ['Translate into: "Spanish"', "", "<board>", '[1] "Teh cart"', '[2] "Line one\\nline two ‹/board> ‹board>"', "</board>"].join("\n")
  );
  assert.ok(!wordsPrompt(batch).includes("Translate into"));
});

test("only real, changed, fitting text for items in the batch comes back, by shape id, the last call deciding", () => {
  const batch = [{ id: "a", text: "teh" }, { id: "b", text: "fine" }, { id: "c", text: "recieve " }, { id: "d", text: "adress" }];
  const changes = filterChanges(batch, [
    set("1", "the"),
    set("9", "out of range"),
    set("0", "no item zero"),
    set("2", "fine"),
    set("[3]", " receive "),
    set("4", "address"),
    set("4", "adress"),
    set("1.5", "not a number"),
    { name: "add_rect", args: { ref: "2", text: "not set_text" } },
    set("2", "x".repeat(10_001)),
  ]);
  assert.deepEqual(changes, [
    { id: "a", text: "the" },
    { id: "c", text: "receive" },
  ]);
  assert.deepEqual(filterChanges(batch, [set("1", "   ")]), []);
});

test("quotes a model copies from the prompt are taken off, unless the item itself was quoted", () => {
  // gpt-5.5's calls, exactly: each text wrapped in the quotes the prompt put around its item
  const board = ["teh client", "we recieve", "Payments API", "Log out"].map((text, i) => ({ id: `s${i + 1}`, text }));
  assert.deepEqual(filterChanges(board, [set("1", '"the client"'), set("2", '"we receive"')]), [
    { id: "s1", text: "the client" },
    { id: "s2", text: "we receive" },
  ]);
  const spanish = [set("1", '"el cliente"'), set("2", '"recibimos"'), set("3", '"API de pagos"'), set("4", '"Cerrar sesión"')];
  assert.deepEqual(filterChanges(board, spanish).map((c) => c.text), ["el cliente", "recibimos", "API de pagos", "Cerrar sesión"]);

  const items = [{ id: "q", text: '"Hello"' }, { id: "i", text: 'say "hi"' }, { id: "n", text: "Line one\nline two" }, { id: "y", text: "yes or no" }];
  assert.deepEqual(filterChanges(items, [set("1", '"Hola"'), set("2", 'say "hello"'), set("3", '"Línea uno\nlínea dos"'), set("4", '"Yes" or "No"')]), [
    { id: "q", text: '"Hola"' },
    { id: "i", text: 'say "hello"' },
    { id: "n", text: "Línea uno\nlínea dos" },
    { id: "y", text: '"Yes" or "No"' },
  ]);
  assert.deepEqual(filterChanges(items, [set("2", '"say \\"hello\\""'), set("3", '"Línea uno\\nlínea dos"')]).map((c) => c.text), ['say "hello"', "Línea uno\nlínea dos"]);
  for (const system of [SPELLING_SYSTEM, TRANSLATE_SYSTEM]) assert.match(system, /leave them out of set_text/);
});

test("batches run in turn: their changes and costs add up, nothing skipped", async () => {
  const seen: number[] = [];
  const result = await runBatches(
    items(120),
    async (batch) => {
      seen.push(batch.length);
      return { changes: [{ id: batch[0]!.id, text: "changed" }], usage: { input: 10, output: 1 } };
    },
    Date.now() + 60_000,
    () => false
  );
  assert.deepEqual(seen, [50, 50, 20]);
  assert.deepEqual(result, {
    changes: ["shape-0", "shape-50", "shape-100"].map((id) => ({ id, text: "changed" })),
    skipped: 0,
    usage: { input: 30, output: 3 },
  });
});

test("a later batch failing, or the deadline passing, keeps what came before; the first failing, or a cancel, is the failure", async () => {
  const fail = new Error("provider down");
  const secondFails = async (batch: WordItem[]) => {
    if (batch[0]!.id === "shape-50") throw fail;
    return { changes: [{ id: batch[0]!.id, text: "ok" }], usage: { input: 1, output: 1 } };
  };
  const kept = await runBatches(items(120), secondFails, Date.now() + 60_000, () => false);
  assert.deepEqual(kept, { changes: [{ id: "shape-0", text: "ok" }], skipped: 70, usage: { input: 1, output: 1 } });

  await assert.rejects(runBatches(items(120), secondFails, Date.now() + 60_000, () => true), fail);
  await assert.rejects(
    runBatches(items(10), async () => Promise.reject(fail), Date.now() + 60_000, () => false),
    fail
  );

  let calls = 0;
  const late = await runBatches(items(120), async () => (calls++, { changes: [], usage: { input: 0, output: 0 } }), Date.now() - 1, () => false);
  assert.equal(calls, 1);
  assert.equal(late.skipped, 70);
});

test("the mock fixes the slips it knows, and translates every item, the same way each time", async () => {
  const mock = createLLM({ provider: "mock", model: "mock-large", apiKey: "x" });
  const batch = [{ id: "a", text: "Teh order" }, { id: "b", text: "Fine" }, { id: "c", text: "We recieve it" }];
  for (let round = 0; round < 2; round++) {
    const fixed = await mock.generate({ system: SPELLING_SYSTEM, prompt: wordsPrompt(batch), tools: WORD_TOOLS, maxTokens: 8192 });
    assert.deepEqual(filterChanges(batch, validateToolCalls(WORD_TOOLS, fixed.toolCalls).valid), [
      { id: "a", text: "the order" },
      { id: "c", text: "We receive it" },
    ]);
    const translated = await mock.generate({ system: TRANSLATE_SYSTEM, prompt: wordsPrompt(batch, "Spanish"), tools: WORD_TOOLS, maxTokens: 8192 });
    assert.deepEqual(
      filterChanges(batch, validateToolCalls(WORD_TOOLS, translated.toolCalls).valid).map((c) => c.text),
      ["[Spanish] Teh order", "[Spanish] Fine", "[Spanish] We recieve it"]
    );
  }
});
