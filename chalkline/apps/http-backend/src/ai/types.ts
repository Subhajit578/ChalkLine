import type { z } from "zod";

export type Tool = { name: string; description: string; schema: z.ZodType };
export type ToolCall = { name: string; args: unknown };
export type Usage = { input: number; output: number };
/** `truncated`: the reply hit the token limit, so its last tool call may be cut off. */
export type Generation = { text: string; toolCalls: ToolCall[]; usage: Usage; truncated?: boolean };

/** Output budget added for models that think before answering: their thinking counts against the same limit. */
export const THINKING_ROOM = 8192;
export type ImageInput = { mediaType: string; base64: string };

export type GenerateRequest = {
  system: string;
  prompt: string;
  tools?: Tool[];
  images?: ImageInput[];
  maxTokens: number;
  signal?: AbortSignal;
  /** True once the calls so far are a whole answer, so no round is spent asking the model for more. */
  finished?: (calls: ToolCall[]) => boolean;
};

/** What each tool call is answered with: the server never runs them, so there is nothing more to say. */
export const DONE = "Done.";

export type AdapterConfig = { apiKey: string; model: string; baseUrl?: string | null };
export type HttpRequest = { url: string; method?: "GET" | "POST"; headers: Record<string, string>; body?: unknown };

/** One provider's dialect: our request → its HTTP request, its reply → our Generation. */
export type Adapter = {
  models(cfg: Omit<AdapterConfig, "model">): HttpRequest & { pick(body: any): string[] };
  generate(cfg: AdapterConfig, req: GenerateRequest, jsonSchema: (tool: Tool) => object): HttpRequest;
  parse(body: any): Generation;
  /** The request that lets the model carry on: its own turn, as sent, then each of its tool calls answered. */
  next(request: HttpRequest, reply: any): HttpRequest;
};
