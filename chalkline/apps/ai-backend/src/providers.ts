import type { Adapter, HttpRequest, StreamEvent } from "./types";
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

/**
 * The model each provider embeds with, for search by meaning. ChalkLine
 * picks it, not the user: vectors only compare within one model, so a choice
 * per key would split every board's vectors between them. Anthropic has
 * no embedding model, and a custom server has no model name to ask for.
 */
export const EMBED_MODELS: Partial<Record<Provider, string>> = {
  openai: "text-embedding-3-small",
  gemini: "gemini-embedding-2",
  mock: "mock-embed",
};
/** The length every vector is asked for at: both real models can be shortened to it, and the column is this wide. */
export const EMBED_DIMS = 768;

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

/**
 * `rejected`: what to say when the provider turns the request down (400, 404), where "check the model chosen" would mislead.
 * `onRefusal`: handed the status and body of a refusal before it is thrown, so development can keep the provider's own words.
 */
type SendOptions = { timeoutMs: number; fetch?: Fetch; signal?: AbortSignal; rejected?: string; onRefusal?: (status: number, body: unknown) => void };

/** A provider's refusal in plain words: never the key or its raw reply. `code` is its error's code, when it gave one. */
function refusal(name: string, status: number, code?: unknown, rejected?: string): ProviderError {
  // OpenAI's refusals to make an image: GPT Image's, then DALL·E's
  if (code === "moderation_blocked" || code === "content_policy_violation") {
    return new ProviderError(`${name} wouldn't make that image: its safety rules blocked it`, 422);
  }
  // Gemini answers a bad key with a 400
  if (status === 401 || status === 403 || code === "API_KEY_INVALID") {
    return new ProviderError(`That key was refused by ${name} - check it was copied whole and hasn't been revoked`, 400);
  }
  // no credit left: Gemini's and Anthropic's 402, OpenAI's 429 with a code; trying again won't help until it's paid
  if (status === 402 || code === "credit_balance_exhausted" || code === "insufficient_quota") {
    return new ProviderError(`${name} says this key's credit has run out - add credit in your ${name} billing, or use another key`, 402);
  }
  // OpenAI's organization, project and key spend limits: someone set them, and only raising one helps
  if (typeof code === "string" && code.endsWith("_spend_limit_exceeded")) {
    return new ProviderError(`${name} says this key has reached a spend limit - raise it in your ${name} settings, or use another key`, 402);
  }
  // Gemini's free tier: a model it leaves out, and a day's allowance used up. Neither clears in a minute
  if (code === "free_tier_excluded") {
    return new ProviderError(`${name}'s free tier doesn't include this model - choose another in AI keys, or turn on billing for this key's project`, 402);
  }
  if (code === "free_tier_day") {
    return new ProviderError(`${name}'s free limit for this model is used up for today - choose another model in AI keys, or try again tomorrow`, 429);
  }
  // one request bigger than the key may send at once (Groq's free tokens a minute): too large for this key, not this key down
  if (status === 413) return new ProviderError(`${name} says that request is too large for this key - ask about less, or use another key`, 413);
  if (status === 429) return new ProviderError(`${name} is rate limiting this key - try again shortly`, 429);
  if (status === 400 || status === 404) return new ProviderError(rejected ?? `${name} rejected the request - check the model chosen in AI keys`, 400);
  return new ProviderError(`${name} is having trouble (${status}) - try again`, 502);
}

/** Which free-tier limit a Gemini 429 names, from its quota ids: none at all for this model, or a day's. A minute's is an ordinary rate limit. */
function freeTierLimit(body: any): string | undefined {
  const details: any[] = Array.isArray(body?.error?.details) ? body.error.details : [];
  const ids = details.flatMap((d) => (Array.isArray(d?.violations) ? d.violations : [])).map((v) => String(v?.quotaId ?? ""));
  if (!ids.some((id) => id.endsWith("-FreeTier"))) return undefined;
  if (/\blimit: 0\b/.test(String(body.error.message ?? ""))) return "free_tier_excluded";
  return ids.some((id) => id.includes("PerDay")) ? "free_tier_day" : undefined;
}

/** Anything key-like in a refusal, masked or not: the value OpenAI repeats back, or what looks like an OpenAI, Anthropic, OpenRouter, Groq or Google key. */
export const KEY_LIKE = /(?<=Incorrect API key provided: )[^\s"]+?(?=\.?(?:[\s"]|$))|\b(?:sk-|gsk_|AIza|AQ\.)[\w\-*•.]+/g;

/** One HTTP call to a provider, up to a 2xx: timeout, one retry on a server error, and errors turned into plain words. */
async function open(provider: Provider, req: HttpRequest, opts: SendOptions) {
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
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).replace(KEY_LIKE, "<key>");
      let body: any = text;
      try {
        body = JSON.parse(text);
      } catch {
        // not JSON (an error page): kept as its text
      }
      opts.onRefusal?.(res.status, body);
      // Gemini's code repeats the status; why (API_KEY_INVALID for a bad key) is a reason in its details
      const reason = Array.isArray(body?.error?.details) ? body.error.details.find((d: { reason?: unknown } | null) => d?.reason)?.reason : undefined;
      const limit = res.status === 429 ? freeTierLimit(body) : undefined;
      throw refusal(name, res.status, limit ?? reason ?? body?.error?.code, opts.rejected);
    }
    return { res, stopped };
  }
}

/** One HTTP call to a provider, answered with JSON. */
export async function send(provider: Provider, req: HttpRequest, opts: SendOptions): Promise<any> {
  const { res, stopped } = await open(provider, req, opts);
  try {
    return await res.json();
  } catch {
    throw stopped() ?? new ProviderError(`${PROVIDER_NAMES[provider]} sent a reply ChalkLine could not read`, 502);
  }
}

/** One HTTP call to a provider, answered as server-sent events, each handed to onEvent as it arrives. */
export async function sendStream(provider: Provider, req: HttpRequest, opts: SendOptions & { onEvent: (e: StreamEvent) => void }) {
  const { res, stopped } = await open(provider, req, opts);
  try {
    await readEvents(res.body!, opts.onEvent);
  } catch (err) {
    // onEvent's own refusal, else the reading stopped: cancelled, too slow, or cut off
    if (err instanceof ProviderError) throw err;
    throw stopped() ?? new ProviderError(`${PROVIDER_NAMES[provider]} stopped answering partway - try again`, 502);
  }
}

/**
 * Server-sent events, as they arrive. Bytes are decoded as a stream, so a
 * character split between chunks survives, and lines are only read once
 * whole: a "\r" at the end of a chunk may be the first half of "\r\n".
 */
export async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (e: StreamEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let event: string | undefined;
  let data: string[] = [];
  const line = (text: string) => {
    if (text === "") {
      if (data.length) onEvent({ ...(event !== undefined && { event }), data: data.join("\n") });
      event = undefined;
      data = [];
    } else if (!text.startsWith(":")) {
      const colon = text.indexOf(":");
      const field = colon === -1 ? text : text.slice(0, colon);
      // one space after the colon belongs to the format, not the value
      const value = colon === -1 ? "" : text.slice(colon + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = rest.split(done ? /\r\n|\r|\n/ : /\r\n|\r(?!$)|\n/);
      rest = done ? "" : lines.pop()!;
      lines.forEach(line);
      if (done) return line("");
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }
}

/** Whether a model makes images, by its name: GPT Image, DALL·E, Gemini's image models (Nano Banana among them). */
export const makesImages = (model: string) => /(^|-)image(-|$)|^dall-e|nano-banana/.test(model);
// speech, transcription, realtime and live voice, music (Lyria) and Deep Research (never through generateContent) can't chat either
const cannotChat = (model: string) =>
  makesImages(model) || /tts|transcribe|realtime|audio|embedding|moderation|whisper|lyria|deep-research|(^|-)live(-|$)/.test(model);
// OpenAI's codex and pro models answer only on its Responses API, not the chat completions we send, and its search models take no tools
const openaiCannotChat = (model: string) => /(^|-)(codex|pro|search-api)(-|$)/.test(model);

/** A key's models split by name: those that chat (draw, ask) and those that make images. */
export function splitModels(provider: Provider, models: string[]) {
  return {
    models: models.filter((m) => !cannotChat(m) && !(provider === "openai" && openaiCannotChat(m))),
    imageModels: models.filter(makesImages),
  };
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
