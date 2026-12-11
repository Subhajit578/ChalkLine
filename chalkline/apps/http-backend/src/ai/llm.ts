import { z } from "zod";
import type { AdapterConfig, Generation, GenerateRequest, Tool, ToolCall } from "./types";
import { ADAPTERS, PROVIDER_NAMES, ProviderError, send, type Fetch, type Provider } from "./providers";
import { mockGenerate } from "./adapters/mock";

export type LLM = { generate(req: GenerateRequest): Promise<Generation> };

// a big drawing is minutes of output on a slow model, and nothing arrives until it is done
const GENERATE_TIMEOUT_MS = 120_000;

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
      const body = await send(provider, adapter.generate(cfg, req, toolJsonSchema), {
        timeoutMs: GENERATE_TIMEOUT_MS,
        fetch: cfg.fetch,
        signal: req.signal,
      });
      let answer: Generation;
      try {
        answer = adapter.parse(body);
      } catch {
        throw new ProviderError(`${PROVIDER_NAMES[provider]} sent a reply ChalkLine could not read`, 502);
      }
      // a cut-off answer is missing its end, and its last tool call is half written
      if (answer.truncated) throw new ProviderError("The model ran out of room before it finished - ask for less, or try another model in AI keys", 422);
      return answer;
    },
  };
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
