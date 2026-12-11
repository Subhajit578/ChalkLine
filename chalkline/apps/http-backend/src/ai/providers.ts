import type { Adapter, HttpRequest } from "./types";
import { openaiAdapter } from "./adapters/openai";
import { anthropicAdapter } from "./adapters/anthropic";
import { geminiAdapter } from "./adapters/gemini";
import { MOCK_MODELS, MOCK_VALID_KEY } from "./adapters/mock";

export { MOCK_VALID_KEY };

const IS_DEV = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";

export const PROVIDERS = ["openai", "anthropic", "gemini"] as const;
export const DEV_PROVIDERS = ["mock", "openai-compatible"] as const;
export type Provider = (typeof PROVIDERS)[number] | (typeof DEV_PROVIDERS)[number];

export const PROVIDER_NAMES: Record<Provider, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Gemini",
  mock: "Mock",
  "openai-compatible": "OpenAI-compatible",
};

export const ADAPTERS: Record<Exclude<Provider, "mock">, Adapter> = {
  openai: openaiAdapter(false),
  "openai-compatible": openaiAdapter(true),
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
};

export function isProvider(value: string): value is Provider {
  return (PROVIDERS as readonly string[]).includes(value) || (IS_DEV && (DEV_PROVIDERS as readonly string[]).includes(value));
}

/** A refusal to show the user: never contains the key or the provider's raw reply. */
export class ProviderError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export type Fetch = typeof fetch;

/** One HTTP call to a provider: timeout, one retry on a server error, and errors turned into plain words. */
export async function send(
  provider: Provider,
  req: HttpRequest,
  opts: { timeoutMs: number; fetch?: Fetch; signal?: AbortSignal }
): Promise<any> {
  const name = PROVIDER_NAMES[provider];
  const doFetch = opts.fetch ?? fetch;
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    // why a call stopped short, if it did: the browser gave up, or the provider was too slow
    const stopped = () =>
      opts.signal?.aborted
        ? new ProviderError("The request was cancelled", 499)
        : timeout.aborted
          ? new ProviderError(`${name} took too long to answer - try again`, 504)
          : null;
    let res: Response;
    try {
      res = await doFetch(req.url, {
        method: req.method ?? "GET",
        headers: { ...req.headers, ...(req.body !== undefined && { "Content-Type": "application/json" }) },
        body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
        signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
      });
    } catch {
      throw stopped() ?? new ProviderError(`Couldn't reach ${name} - try again`, 502);
    }
    if (res.status >= 500 && attempt === 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    if (res.status === 401 || res.status === 403) throw new ProviderError(`That key was refused by ${name} - it may have been revoked`, 400);
    if (res.status === 429) throw new ProviderError(`${name} is rate limiting this key - try again shortly`, 429);
    if (res.status === 400 || res.status === 404) throw new ProviderError(`${name} rejected the request - check the model chosen in AI keys`, 400);
    if (!res.ok) throw new ProviderError(`${name} is having trouble (${res.status}) - try again`, 502);
    try {
      return await res.json();
    } catch {
      throw stopped() ?? new ProviderError(`${name} sent a reply ChalkLine could not read`, 502);
    }
  }
}

/** The models a key can use; also how a key is tested, since listing models is free. */
export async function listModels(provider: Provider, apiKey: string, baseUrl?: string | null, f?: Fetch): Promise<string[]> {
  if (provider === "mock") {
    if (apiKey !== MOCK_VALID_KEY) throw new ProviderError("That key was refused by Mock", 400);
    return MOCK_MODELS;
  }
  if (provider === "openai-compatible" && !baseUrl) {
    throw new ProviderError("A base URL is required for an OpenAI-compatible provider", 400);
  }
  const req = ADAPTERS[provider].models({ apiKey, baseUrl });
  const body = await send(provider, req, { timeoutMs: 5000, fetch: f });
  try {
    return req.pick(body).sort();
  } catch {
    throw new ProviderError(`${PROVIDER_NAMES[provider]} sent a reply ChalkLine could not read`, 502);
  }
}
