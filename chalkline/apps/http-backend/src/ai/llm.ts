import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Adapter, AdapterConfig, Generation, GenerateRequest, HttpRequest, Tool, ToolCall } from "./types";
import { ADAPTERS, PROVIDER_NAMES, ProviderError, send, type Fetch, type Provider } from "./providers";
import { mockGenerate } from "./adapters/mock";

export type LLM = { generate(req: GenerateRequest): Promise<Generation> };

// a big drawing is minutes of output on a slow model, and nothing arrives until it is done; every round shares it
const GENERATE_TIMEOUT_MS = 120_000;

// a model may hold calls back until it hears the first ones worked; Claude can draw a login flow two calls at a time
const MAX_ROUNDS = 8;

/** Development only: each round's request body (never headers or URL, which carry the key) and raw reply. */
export const LAST_REPLY = join(tmpdir(), "chalkline-last-reply.json");

export function toolJsonSchema(tool: Tool): object {
  const { $schema, ...schema } = z.toJSONSchema(tool.schema) as Record<string, unknown>;
  return schema;
}

/** One interface for every provider: feature code never names a vendor. */
export function createLLM(cfg: AdapterConfig & { provider: Provider; fetch?: Fetch }): LLM {
  const { provider } = cfg;
  if (provider === "mock") return { generate: async (req) => mockGenerate(req, cfg.model) };
  const adapter = ADAPTERS[provider];
  return {
    async generate(req) {
      const answer: Generation = { text: "", toolCalls: [], usage: { input: 0, output: 0 } };
      const recorded: unknown[] = [];
      let answered = 0;
      const deadline = Date.now() + GENERATE_TIMEOUT_MS;
      let request: HttpRequest | null = adapter.generate(cfg, req, toolJsonSchema);
      while (request && answered < MAX_ROUNDS && Date.now() < deadline) {
        try {
          const timeoutMs = Math.max(1, deadline - Date.now());
          const body = await send(provider, request, { timeoutMs, fetch: cfg.fetch, signal: req.signal });
          if (process.env.NODE_ENV === "development") {
            recorded.push({ request: request.body, reply: body });
            writeFileSync(LAST_REPLY, JSON.stringify({ provider, model: cfg.model, rounds: recorded }, null, 2));
          }
          const reply = read(provider, adapter, body);
          answered++;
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
  };
}

/** One reply in our shape, or a plain-word error: unreadable (502), or cut off by the token limit (422). */
function read(provider: Provider, adapter: Adapter, body: unknown): Generation {
  let reply: Generation;
  try {
    reply = adapter.parse(body);
  } catch {
    throw new ProviderError(`${PROVIDER_NAMES[provider]} sent a reply ChalkLine could not read`, 502);
  }
  // a cut-off answer is missing its end, and its last tool call is half written
  if (reply.truncated) throw new ProviderError("The model ran out of room before it finished - ask for less, or try another model in AI keys", 422);
  return reply;
}

/** A model is untrusted input: every tool call is checked against its tool's schema before it is used. */
export function validateToolCalls(tools: Tool[], calls: ToolCall[]): { valid: ToolCall[]; rejected: number } {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const valid: ToolCall[] = [];
  for (const call of calls) {
    const parsed = byName.get(call.name)?.schema.safeParse(call.args);
    if (parsed?.success) valid.push({ name: call.name, args: parsed.data });
  }
  return { valid, rejected: calls.length - valid.length };
}
