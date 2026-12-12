import { DONE, THINKING_ROOM, type Adapter } from "../types";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
// 2.5 and later think by default, and the thinking counts against maxOutputTokens
const thinks = (model: string) => /^gemini-(2\.5|[3-9])/.test(model);
const KEPT = new Set(["type", "format", "description", "nullable", "enum", "items", "properties", "required"]);

/** Gemini accepts only part of JSON Schema; anything else makes it refuse the whole request. */
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (typeof schema !== "object" || schema === null) return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (!KEPT.has(key)) continue;
    if (key === "properties") {
      out.properties = Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, geminiSchema(v)]));
    } else {
      out[key] = key === "items" ? geminiSchema(value) : value;
    }
  }
  return out;
}

export const geminiAdapter: Adapter = {
  models: ({ apiKey }) => ({
    url: `${BASE}/models`,
    headers: { "x-goog-api-key": apiKey },
    pick: (b) =>
      b.models
        .filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m: { name: string }) => m.name.replace(/^models\//, "")),
  }),

  generate: ({ apiKey, model }, req, jsonSchema) => ({
    url: `${BASE}/models/${encodeURIComponent(model)}:generateContent`,
    method: "POST",
    headers: { "x-goog-api-key": apiKey },
    body: {
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [
        {
          role: "user",
          parts: [
            { text: req.prompt },
            ...(req.images ?? []).map((i) => ({ inlineData: { mimeType: i.mediaType, data: i.base64 } })),
          ],
        },
      ],
      generationConfig: { maxOutputTokens: req.maxTokens + (thinks(model) ? THINKING_ROOM : 0) },
      ...(req.tools?.length && {
        tools: [
          {
            functionDeclarations: req.tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: geminiSchema(jsonSchema(t)),
            })),
          },
        ],
      }),
    },
  }),

  parse: (b) => {
    const parts: { text?: string; functionCall?: { name: string; args?: unknown } }[] = b.candidates?.[0]?.content?.parts ?? [];
    return {
      text: parts.map((p) => p.text ?? "").join(""),
      toolCalls: parts.filter((p) => p.functionCall).map((p) => ({ name: p.functionCall!.name, args: p.functionCall!.args ?? {} })),
      usage: { input: b.usageMetadata?.promptTokenCount ?? 0, output: b.usageMetadata?.candidatesTokenCount ?? 0 },
      truncated: b.candidates?.[0]?.finishReason === "MAX_TOKENS",
    };
  },

  next: (request, b) => {
    const body = request.body as { contents: unknown[] };
    // sent back exactly as it came: thinking models refuse a turn whose thought signatures were dropped
    const turn = b.candidates[0].content;
    const calls = (turn.parts as { functionCall?: { id?: string; name: string } }[]).flatMap((p) => (p.functionCall ? [p.functionCall] : []));
    return {
      ...request,
      body: {
        ...body,
        contents: [
          ...body.contents,
          turn,
          { role: "user", parts: calls.map((c) => ({ functionResponse: { ...(c.id && { id: c.id }), name: c.name, response: { result: DONE } } })) },
        ],
      },
    };
  },
};
