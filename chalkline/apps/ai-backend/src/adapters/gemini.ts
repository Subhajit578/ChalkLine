import { DONE, THINKING_ROOM, type Adapter } from "../types";

const BASE = "https://generativelanguage.googleapis.com/v1beta";
// a -latest alias names the newest of its family, so it's one of these too
const latest = (model: string) => /^gemini-.*-latest$/.test(model);
// 2.5 and later think by default, and the thinking counts against maxOutputTokens
const thinks = (model: string) => /^gemini-(2\.5|[3-9])/.test(model) || latest(model);
// 3 and later take a thinking level, and every one of them takes "low"
const levelled = (model: string) => /^gemini-[3-9]/.test(model) || latest(model);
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

  image: {
    request: ({ apiKey, model }, req) => ({
      url: `${BASE}/models/${encodeURIComponent(model)}:generateContent`,
      method: "POST",
      headers: { "x-goog-api-key": apiKey },
      // some image models only answer with text and image together; the text is left unread
      body: {
        contents: [{ role: "user", parts: [{ text: req.prompt }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: "1:1" } },
      },
    }),
    parse: (b) => {
      const candidate = b.candidates?.[0];
      const part = candidate?.content?.parts?.find((p: { inlineData?: { data?: string } }) => p.inlineData?.data);
      if (part) return { base64: part.inlineData.data };
      const why = String(b.promptFeedback?.blockReason ?? candidate?.finishReason ?? "");
      if (/SAFETY|PROHIBITED|BLOCKLIST/.test(why)) return { refused: "Gemini wouldn't make that image: its safety rules blocked it" };
      return { refused: "Gemini sent no image - try again, or describe it differently" };
    },
  },

  embed: {
    request: ({ apiKey, model }, req, dims) => ({
      url: `${BASE}/models/${encodeURIComponent(model)}:batchEmbedContents`,
      method: "POST",
      headers: { "x-goog-api-key": apiKey },
      body: {
        // one text to a request: several parts in one would come back as a single vector
        requests: req.inputs.map(({ title, text }) => ({
          model: `models/${model}`,
          // gemini-embedding-2 takes no task type: the task is written into the text, in the docs' own wording
          content: { parts: [{ text: req.kind === "query" ? `task: search result | query: ${text}` : `title: ${title || "none"} | text: ${text}` }] },
          output_dimensionality: dims,
        })),
      },
    }),
    parse: (b) => b.embeddings.map((e: { values: number[] }) => e.values),
  },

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
      generationConfig: {
        maxOutputTokens: req.maxTokens + (thinks(model) ? THINKING_ROOM : 0),
        ...(levelled(model) && { thinkingConfig: { thinkingLevel: "low" } }),
      },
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

  streaming: (request) => ({ ...request, url: request.url.replace(/:generateContent$/, ":streamGenerateContent?alt=sse") }),

  // each event is a whole response, holding the next piece of text; the token counts so far come with every one
  delta: ({ data }) => {
    const e = JSON.parse(data);
    const candidate = e.candidates?.[0];
    const parts: { text?: string; thought?: boolean }[] = candidate?.content?.parts ?? [];
    return {
      text: parts.filter((p) => !p.thought).map((p) => p.text ?? "").join("") || undefined,
      done: candidate?.finishReason != null,
      truncated: candidate?.finishReason === "MAX_TOKENS",
      failed: e.error != null,
      usage: { input: e.usageMetadata?.promptTokenCount, output: e.usageMetadata?.candidatesTokenCount },
    };
  },
};
