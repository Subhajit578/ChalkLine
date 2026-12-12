/**
 * What each AI model can really do, measured once, before features rely on it.
 *
 *   OPENAI_API_KEY=… ANTHROPIC_API_KEY=… GEMINI_API_KEY=… \
 *     pnpm ai:capabilities openai:gpt-4o-mini anthropic:<model> gemini:<model>
 *
 * Keys come from your shell, never from the app. Writes
 * apps/http-backend/src/ai/capabilities.json and saves every real reply under
 * apps/http-backend/tests/ai/fixtures/recorded/. See AISuperpower.md, Phase 0.5.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync, crc32 } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ai = join(root, "apps/http-backend");
const require = createRequire(join(ai, "package.json"));
const { createLLM, validateToolCalls } = require("./dist/ai/llm.js");
const { DRAW_TOOLS } = require("./dist/ai/drawTools.js");

const KEYS = { openai: "OPENAI_API_KEY", anthropic: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY", mock: null };
const OUT = join(ai, "src/ai/capabilities.json");
const RECORDED = join(ai, "tests/ai/fixtures/recorded");

function redSquarePng(size = 16) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([220, 30, 30]))]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}

const system = "You draw on a whiteboard using only the tools you are given. Coordinates are pixels, y grows down.";
const PROBES = {
  text: { prompt: "Reply with exactly the word: ready", ok: (a) => /ready/i.test(a.text) },
  tools: {
    prompt: "Add one blue rectangle at x=10, y=20, 100 wide and 50 tall.",
    tools: DRAW_TOOLS.filter((t) => t.name === "add_rect"),
    ok: (a, v) => v.valid.length >= 1,
  },
  multiTools: {
    prompt: "Draw a box labelled Client with an arrow pointing to a box labelled API.",
    tools: DRAW_TOOLS,
    ok: (a, v) => v.valid.length >= 3,
  },
  vision: {
    prompt: "What colour is this square? Answer with one word.",
    images: [{ mediaType: "image/png", base64: redSquarePng() }],
    ok: (a) => /red/i.test(a.text),
  },
};

async function check(provider, model) {
  const apiKey = KEYS[provider] === null ? "mock" : process.env[KEYS[provider]];
  if (!apiKey) return { skipped: `set ${KEYS[provider]}` };
  const result = { checkedAt: new Date().toISOString() };
  let strict = true;
  let ms = 0;
  for (const [name, probe] of Object.entries(PROBES)) {
    const recordingFetch = async (url, init) => {
      const res = await fetch(url, init);
      const body = await res.clone().text();
      mkdirSync(RECORDED, { recursive: true });
      writeFileSync(join(RECORDED, `${provider}.${model.replace(/[^\w.-]/g, "_")}.${name}.json`), body);
      return res;
    };
    const started = Date.now();
    try {
      const llm = createLLM({ provider, model, apiKey, fetch: recordingFetch });
      // one round: a probe records the model's first reply, not a later "done"
      const answer = await llm.generate({ system, prompt: probe.prompt, tools: probe.tools, images: probe.images, maxTokens: 1024, finished: () => true });
      const validated = validateToolCalls(probe.tools ?? [], answer.toolCalls);
      if (probe.tools && validated.rejected > 0) strict = false;
      result[name] = probe.ok(answer, validated);
    } catch (err) {
      result[name] = false;
      result[`${name}Error`] = err.message;
    }
    ms += Date.now() - started;
  }
  result.strictArgs = strict && result.tools === true;
  result.avgMs = Math.round(ms / Object.keys(PROBES).length);
  return result;
}

const targets = process.argv.slice(2);
if (targets.length === 0) {
  console.error("Name the models to check, e.g. pnpm ai:capabilities openai:gpt-4o-mini mock:mock-large");
  process.exit(2);
}

const table = JSON.parse(readFileSync(OUT, "utf8"));
for (const target of targets) {
  const [provider, ...rest] = target.split(":");
  const model = rest.join(":");
  if (!(provider in KEYS) || !model) {
    console.error(`skip ${target}: use provider:model with provider one of ${Object.keys(KEYS).join(", ")}`);
    continue;
  }
  process.stdout.write(`${target} … `);
  const result = await check(provider, model);
  if (result.skipped) {
    console.log(`skipped (${result.skipped})`);
    continue;
  }
  table[target] = result;
  console.log(["text", "tools", "multiTools", "strictArgs", "vision"].map((k) => `${k}:${result[k] ? "✓" : "✗"}`).join("  "), `${result.avgMs}ms`);
}
const json = JSON.stringify(table, null, 2) + "\n";
writeFileSync(OUT, json);
// the API reads the compiled copy, which the build above produced before this run's results existed
writeFileSync(join(ai, "dist/ai/capabilities.json"), json);
console.log(`\nWrote ${OUT} - restart the API to use it`);
