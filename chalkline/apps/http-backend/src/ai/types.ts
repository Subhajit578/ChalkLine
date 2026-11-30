import type { z } from "zod";

export type Tool = { name: string; description: string; schema: z.ZodType };
export type ToolCall = { name: string; args: unknown };
export type Usage = { input: number; output: number };
export type Generation = { text: string; toolCalls: ToolCall[]; usage: Usage };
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
