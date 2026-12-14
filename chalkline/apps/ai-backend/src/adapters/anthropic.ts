import { DONE, type Adapter } from "../types";

const BASE = "https://api.anthropic.com/v1";
const VERSION = "2023-06-01";

export const anthropicAdapter: Adapter = {
  models: ({ apiKey }) => ({
    url: `${BASE}/models`,
    headers: { "x-api-key": apiKey, "anthropic-version": VERSION },
    pick: (b) => b.data.map((m: { id: string }) => m.id),
  }),

  generate: ({ apiKey, model }, req, jsonSchema) => ({
    url: `${BASE}/messages`,
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": VERSION },
    body: {
      model,
      max_tokens: req.maxTokens,
      // one cache mark on the system prompt covers the tools too, which come before it in the cache's order
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: [
            ...(req.images ?? []).map((i) => ({
              type: "image",
              source: { type: "base64", media_type: i.mediaType, data: i.base64 },
            })),
            { type: "text", text: req.prompt },
          ],
        },
      ],
      ...(req.tools?.length && {
        tools: req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: jsonSchema(t) })),
      }),
    },
  }),

  parse: (b) => {
    const blocks: { type: string; text?: string; name?: string; input?: unknown }[] = b.content;
    return {
      text: blocks.filter((c) => c.type === "text").map((c) => c.text).join(""),
      toolCalls: blocks.filter((c) => c.type === "tool_use").map((c) => ({ name: c.name!, args: c.input })),
      usage: { input: b.usage?.input_tokens ?? 0, output: b.usage?.output_tokens ?? 0 },
      truncated: b.stop_reason === "max_tokens",
    };
  },

  next: (request, b) => {
    const body = request.body as { messages: unknown[] };
    const calls = (b.content as { type: string; id: string }[]).filter((c) => c.type === "tool_use");
    return {
      ...request,
      body: {
        ...body,
        messages: [
          ...body.messages,
          { role: "assistant", content: b.content },
          { role: "user", content: calls.map((c) => ({ type: "tool_result", tool_use_id: c.id, content: DONE })) },
        ],
      },
    };
  },

  streaming: (request) => ({ ...request, body: { ...(request.body as object), stream: true } }),

  delta: ({ data }) => {
    const e = JSON.parse(data);
    if (e.type === "content_block_delta") return { text: e.delta?.type === "text_delta" ? e.delta.text : undefined };
    if (e.type === "message_start") return { usage: { input: e.message?.usage?.input_tokens } };
    if (e.type === "message_delta") return { truncated: e.delta?.stop_reason === "max_tokens", usage: { output: e.usage?.output_tokens } };
    if (e.type === "message_stop") return { done: true };
    return { failed: e.type === "error" };
  },
};
