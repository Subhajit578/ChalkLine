import type { z } from "zod";

export type Tool = { name: string; description: string; schema: z.ZodType };
export type ToolCall = { name: string; args: unknown };
export type Usage = { input: number; output: number };
/** `truncated`: the reply hit the token limit, so its last tool call may be cut off. */
export type Generation = { text: string; toolCalls: ToolCall[]; usage: Usage; truncated?: boolean };

/** Output budget added for models that think before answering: their thinking counts against the same limit. */
export const THINKING_ROOM = 8192;
/** `detail: "high"`: look closely, for OpenAI, where pointing at parts needs it. */
export type ImageInput = { mediaType: string; base64: string; detail?: "high" };

export type GenerateRequest = {
  system: string;
  prompt: string;
  tools?: Tool[];
  images?: ImageInput[];
  maxTokens: number;
  signal?: AbortSignal;
  /** True once the calls so far are a whole answer, so no round is spent asking the model for more. */
  finished?: (calls: ToolCall[]) => boolean;
  /** Keep a reply the token limit cut off, marked `truncated`, rather than refuse it: only for plain text the caller trims (a description). */
  keepCutOff?: boolean;
};

/** Making an image from words. */
export type ImageRequest = { prompt: string; signal?: AbortSignal };
/** The image made, as base64; its type is read from the bytes when it's stored. */
export type ImageResult = { base64: string };

/**
 * Turning text into vectors, for search. A document is a piece of a board,
 * under its board's name; a query is what someone searched for. The two are
 * told apart because some models are trained to be asked that way.
 */
export type EmbedRequest = { inputs: { title?: string; text: string }[]; kind: "document" | "query"; signal?: AbortSignal };

/** What each tool call is answered with: the server never runs them, so there is nothing more to say. */
export const DONE = "Done.";

/** One server-sent event of a streamed answer. */
export type StreamEvent = { event?: string; data: string };
/** What one event adds to a streamed answer. `failed`: the provider reported an error partway. */
export type Delta = { text?: string; done?: boolean; truncated?: boolean; failed?: boolean; usage?: Partial<Usage> };

/** `extra`: fields added to an OpenAI-style request body, such as a free model's reasoning effort. */
export type AdapterConfig = { apiKey: string; model: string; baseUrl?: string | null; extra?: Record<string, unknown> };
export type HttpRequest = { url: string; method?: "GET" | "POST"; headers: Record<string, string>; body?: unknown };

/** One provider's dialect: our request → its HTTP request, its reply → our Generation. */
export type Adapter = {
  models(cfg: Omit<AdapterConfig, "model">): HttpRequest & { pick(body: any): string[] };
  generate(cfg: AdapterConfig, req: GenerateRequest, jsonSchema: (tool: Tool) => object): HttpRequest;
  parse(body: any): Generation;
  /** The request that lets the model carry on: its own turn, as sent, then each of its tool calls answered. */
  next(request: HttpRequest, reply: any): HttpRequest;
  /** A generate request, changed to ask for the answer as a stream of events. */
  streaming(request: HttpRequest): HttpRequest;
  /** One event of that stream, read. */
  delta(e: StreamEvent): Delta;
  /** Making an image, for providers that can: the request, and the image read from the reply, or why there's none in plain words. */
  image?: { request(cfg: AdapterConfig, req: ImageRequest): HttpRequest; parse(body: any): ImageResult | { refused: string } };
  /** Embedding text, for providers that can: the request for vectors of `dims` numbers, and the vectors read from the reply, in the inputs' order. */
  embed?: { request(cfg: AdapterConfig, req: EmbedRequest, dims: number): HttpRequest; parse(body: any): number[][] };
};
