import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Adapter, AdapterConfig, EmbedRequest, Generation, GenerateRequest, HttpRequest, ImageRequest, ImageResult, Tool, ToolCall, Usage } from "./types";
import { ADAPTERS, EMBED_DIMS, PROVIDER_NAMES, ProviderError, send, sendStream, type Fetch, type Provider } from "./providers";
import { mockEmbed, mockGenerate, mockImage } from "./adapters/mock";

export type LLM = {
  generate(req: GenerateRequest): Promise<Generation>;
  /** A text answer (no tools) as it is written: onText gets each piece, and it resolves with the whole. */
  stream(req: GenerateRequest, onText: (text: string) => void): Promise<Generation>;
  /** An image made from words, by a model that makes images. */
  image(req: ImageRequest): Promise<ImageResult>;
  /** One vector of EMBED_DIMS numbers for each input, in order, by a model that embeds. */
  embed(req: EmbedRequest): Promise<number[][]>;
};

// a big drawing is minutes of output on a slow model, and nothing arrives until it is done; every round shares it
const GENERATE_TIMEOUT_MS = 120_000;
// a search is waiting on it
const EMBED_TIMEOUT_MS = 20_000;

const OUT_OF_ROOM = "The model ran out of room before it finished - ask for less, or try another model in AI keys";

// how fast the mock "writes", so streaming shows in development
const MOCK_WORD_MS = 30;

// a model may hold calls back until it hears the first ones worked; Claude can draw a login flow two calls at a time
const MAX_ROUNDS = 8;

/** Development only: each round's request body (never headers or URL, which carry the key) and raw reply. */
export const LAST_REPLY = join(tmpdir(), "chalkline-last-reply.json");

/** A request or reply as LAST_REPLY keeps it: images (long base64) and vectors (long runs of numbers) shown by their length. */
export function withoutImages(value: unknown): unknown {
  if (typeof value === "string") return value.length > 1000 && /^[A-Za-z0-9+/=]+$/.test(value) ? `<${value.length} base64 characters>` : value;
  if (Array.isArray(value)) return value.length > 64 && value.every((n) => typeof n === "number") ? `<${value.length} numbers>` : value.map(withoutImages);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutImages(v)]));
  return value;
}

/** Development only: one call written to LAST_REPLY, images and vectors shortened. */
function keep(call: object) {
  if (process.env.NODE_ENV === "development") writeFileSync(LAST_REPLY, JSON.stringify(withoutImages(call), null, 2));
}

export function toolJsonSchema(tool: Tool): object {
  const { $schema, ...schema } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
  return schema;
}

/** One interface for every provider: feature code never names a vendor. */
export function createLLM(cfg: AdapterConfig & { provider: Provider; fetch?: Fetch }): LLM {
  const { provider } = cfg;
  if (provider === "mock") {
    return {
      generate: async (req) => mockGenerate(req, cfg.model),
      async stream(req, onText) {
        const answer = mockGenerate(req, cfg.model);
        for (const word of answer.text.split(/(?<= )/)) {
          await new Promise((resolve) => setTimeout(resolve, MOCK_WORD_MS));
          if (req.signal?.aborted) throw new ProviderError("The request was cancelled", 499);
          onText(word);
        }
        return answer;
      },
      image: async (req) => ({ base64: mockImage(req.prompt).toString("base64") }),
      async embed(req) {
        // a question with ⚠ in it is turned away as a busy provider would, so a test can watch search carry on without meaning
        if (req.kind === "query" && req.inputs.some((input) => input.text.includes("⚠"))) {
          throw new ProviderError("Mock is rate limiting this key - try again shortly", 429);
        }
        // the words alone: a board's name in every piece would make every piece of a board alike
        return mockEmbed(req.inputs.map((input) => input.text), EMBED_DIMS);
      },
    };
  }
  const adapter = ADAPTERS[provider];
  const name = PROVIDER_NAMES[provider];
  return {
    async generate(req) {
      const answer: Generation = { text: "", toolCalls: [], usage: { input: 0, output: 0 } };
      const rounds: unknown[] = [];
      // a refused round is kept too, with the provider's own words
      const save = (round: object) => {
        rounds.push(round);
        keep({ provider, model: cfg.model, rounds });
      };
      let answered = 0;
      const deadline = Date.now() + GENERATE_TIMEOUT_MS;
      let request: HttpRequest | null = adapter.generate(cfg, req, toolJsonSchema);
      while (request && answered < MAX_ROUNDS && Date.now() < deadline) {
        try {
          const timeoutMs = Math.max(1, deadline - Date.now());
          const sent = request.body;
          const onRefusal = (status: number, reply: unknown) => save({ request: sent, status, reply });
          const body = await send(provider, request, { timeoutMs, fetch: cfg.fetch, signal: req.signal, onRefusal });
          save({ request: sent, reply: body });
          const reply = read(provider, adapter, body, req.keepCutOff);
          answered++;
          if (reply.truncated) answer.truncated = true;
          answer.text = reply.text;
          answer.toolCalls.push(...reply.toolCalls);
          answer.usage.input += reply.usage.input;
          answer.usage.output += reply.usage.output;
          request = reply.toolCalls.length === 0 || req.finished?.(answer.toolCalls) ? null : adapter.next(request, body);
        } catch (err) {
          // a later round failing keeps what the earlier ones gave; a cancel is still a cancel
          if (answered === 0 || (err instanceof ProviderError && err.status === 499)) throw err;
          request = null;
        }
      }
      return answer;
    },

    async stream(req, onText) {
      const answer: Generation = { text: "", toolCalls: [], usage: { input: 0, output: 0 } };
      let ended = false;
      let cut = false;
      // the provider's own events, so a real stream can be checked against the fixtures
      const events: unknown[] = [];
      const request = adapter.streaming(adapter.generate(cfg, req, toolJsonSchema));
      await sendStream(provider, request, {
        timeoutMs: GENERATE_TIMEOUT_MS,
        fetch: cfg.fetch,
        signal: req.signal,
        onRefusal: (status, reply) => keep({ provider, model: cfg.model, request: request.body, status, reply }),
        onEvent: (e) => {
          if (process.env.NODE_ENV === "development") events.push(e);
          let delta;
          try {
            delta = adapter.delta(e);
          } catch {
            throw new ProviderError(`${name} sent a reply ChalkLine could not read`, 502);
          }
          if (delta.failed) throw new ProviderError(`${name} stopped answering partway - try again`, 502);
          if (delta.text) {
            answer.text += delta.text;
            onText(delta.text);
          }
          // each count is the total so far, so the latest wins
          for (const key of ["input", "output"] as (keyof Usage)[]) {
            const count = delta.usage?.[key];
            if (typeof count === "number") answer.usage[key] = count;
          }
          cut ||= delta.truncated === true;
          ended ||= delta.done === true;
        },
      });
      keep({ provider, model: cfg.model, request: request.body, text: answer.text, events });
      if (cut) throw new ProviderError(OUT_OF_ROOM, 422);
      if (!ended) throw new ProviderError(`${name} stopped answering partway - try again`, 502);
      return answer;
    },

    async image(req) {
      if (!adapter.image) throw new ProviderError(`${name} can't make images - choose an OpenAI or Gemini Images model in AI keys`, 400);
      const request = adapter.image.request(cfg, req);
      const call = { provider, model: cfg.model, request: request.body };
      const onRefusal = (status: number, reply: unknown) => keep({ ...call, status, reply });
      const body = await send(provider, request, { timeoutMs: GENERATE_TIMEOUT_MS, fetch: cfg.fetch, signal: req.signal, onRefusal });
      keep({ ...call, reply: body });
      let made: ImageResult | { refused: string };
      try {
        made = adapter.image.parse(body);
      } catch {
        throw new ProviderError(`${name} sent a reply ChalkLine could not read`, 502);
      }
      if ("refused" in made) throw new ProviderError(made.refused, 422);
      return made;
    },

    async embed(req) {
      if (!adapter.embed) throw new ProviderError(`${name} has no model for searching by meaning - add an OpenAI or Gemini key in AI keys`, 400);
      const request = adapter.embed.request(cfg, req, EMBED_DIMS);
      const call = { provider, model: cfg.model, request: request.body };
      const body = await send(provider, request, {
        timeoutMs: EMBED_TIMEOUT_MS,
        fetch: cfg.fetch,
        signal: req.signal,
        rejected: `${name} rejected the request - this key may not be allowed to use ${cfg.model}`,
        onRefusal: (status, reply) => keep({ ...call, status, reply }),
      });
      keep({ ...call, reply: body });
      const unreadable = new ProviderError(`${name} sent a reply ChalkLine could not read`, 502);
      let vectors: number[][];
      try {
        vectors = adapter.embed.parse(body);
      } catch {
        throw unreadable;
      }
      // a model's reply is untrusted input, and these numbers go into SQL: one vector an input, every number one a 4-byte float holds
      // (a vector of nothing but zeros has no direction, and its likeness to anything is not a number)
      const whole = (v: unknown): v is number[] =>
        Array.isArray(v) && v.length >= EMBED_DIMS && v.every((n) => typeof n === "number" && Math.abs(n) <= 1e6) && v.slice(0, EMBED_DIMS).some((n) => n !== 0);
      if (!Array.isArray(vectors) || vectors.length !== req.inputs.length || !vectors.every(whole)) throw unreadable;
      // a longer vector is cut to its opening numbers, which is all asking for fewer does: both models are trained for it
      return vectors.map((v) => (v.length === EMBED_DIMS ? v : v.slice(0, EMBED_DIMS)));
    },
  };
}

/** One reply in our shape, or a plain-word error: unreadable (502), or cut off by the token limit (422) unless the caller keeps that. */
function read(provider: Provider, adapter: Adapter, body: unknown, keepCutOff = false): Generation {
  let reply: Generation;
  try {
    reply = adapter.parse(body);
  } catch {
    throw new ProviderError(`${PROVIDER_NAMES[provider]} sent a reply ChalkLine could not read`, 502);
  }
  // a cut-off answer is missing its end, and its last tool call is half written
  if (reply.truncated && !keepCutOff) throw new ProviderError(OUT_OF_ROOM, 422);
  return reply;
}

/** A call's fields with any sent as JSON text read as JSON, and { field: value } unwrapped to its value: Claude sometimes sends a nested array so. */
function fromJsonText(args: unknown): unknown {
  if (!args || typeof args !== "object") return args;
  return Object.fromEntries(
    Object.entries(args).map(([field, value]) => {
      if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return [field, value];
      try {
        const read = JSON.parse(value);
        const wrapped = read && typeof read === "object" && !Array.isArray(read) && Object.keys(read).length === 1 && field in read;
        return [field, wrapped ? read[field] : read];
      } catch {
        return [field, value];
      }
    }),
  );
}

/** The schema under .optional(), .default() and the like, or inside a pipe. */
function bare(schema: z.ZodType): z.ZodType {
  const def = schema._zod.def as { type: string; innerType?: z.ZodType; in?: z.ZodType; out?: z.ZodType };
  if (def.innerType) return bare(def.innerType);
  if (def.type === "pipe") return bare(def.in!._zod.def.type === "transform" ? def.out! : def.in!);
  return schema;
}

/** A list of objects that isn't a list, with its one item's fields at the top level beside it: those fields put back as its item. Claude sent a wireframe's one screen so. */
function regather(schema: z.ZodType, args: unknown): unknown {
  const top = bare(schema);
  if (!(top instanceof z.ZodObject) || !args || typeof args !== "object" || Array.isArray(args)) return args;
  const fields: Record<string, unknown> = { ...args };
  for (const [name, field] of Object.entries(top.shape)) {
    const list = bare(field as z.ZodType);
    const value = fields[name];
    if (!(list instanceof z.ZodArray) || (Array.isArray(value) && value.length)) continue;
    const item = bare(list.element as z.ZodType);
    if (!(item instanceof z.ZodObject)) continue;
    const spilled = Object.keys(fields).filter((key) => Object.hasOwn(item.shape, key) && !Object.hasOwn(top.shape, key));
    if (!spilled.length) continue;
    fields[name] = [Object.fromEntries(spilled.map((key) => [key, fields[key]]))];
    for (const key of spilled) delete fields[key];
  }
  return fields;
}

/** A model is untrusted input: every tool call is checked against its tool's schema before it is used. */
export function validateToolCalls(tools: Tool[], calls: ToolCall[]): { valid: ToolCall[]; rejected: number } {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const valid: ToolCall[] = [];
  for (const call of calls) {
    const schema = byName.get(call.name)?.schema;
    let parsed = schema?.safeParse(call.args);
    // each repair is tried only if the one before fails, and goes through the same schema
    if (parsed?.success === false) {
      const read = fromJsonText(call.args);
      parsed = schema!.safeParse(read);
      if (!parsed.success) parsed = schema!.safeParse(regather(schema!, read));
    }
    if (parsed?.success) valid.push({ name: call.name, args: parsed.data });
  }
  return { valid, rejected: calls.length - valid.length };
}
