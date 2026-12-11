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
};

export type AdapterConfig = { apiKey: string; model: string; baseUrl?: string | null };
export type HttpRequest = { url: string; method?: "GET" | "POST"; headers: Record<string, string>; body?: unknown };

/** One provider's dialect: our request → its HTTP request, its reply → our Generation. */
export type Adapter = {
  models(cfg: Omit<AdapterConfig, "model">): HttpRequest & { pick(body: any): string[] };
  generate(cfg: AdapterConfig, req: GenerateRequest, jsonSchema: (tool: Tool) => object): HttpRequest;
  parse(body: any): Generation;
};
