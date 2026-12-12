import { DONE, THINKING_ROOM, type Adapter, type ToolCall } from "../types";

const OPENAI = "https://api.openai.com/v1";
// o1, o3, gpt-5…: their reasoning is billed against max_completion_tokens
const thinks = (model: string) => /^(o\d|gpt-5)/.test(model);

/** OpenAI, and anything that speaks its API (Ollama, LiteLLM, vLLM) when given a base URL. */
export function openaiAdapter(compatible: boolean): Adapter {
  const base = (baseUrl?: string | null) => (compatible ? (baseUrl ?? "").replace(/\/+$/, "") : OPENAI);
  return {
    models: ({ apiKey, baseUrl }) => ({
      url: `${base(baseUrl)}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      pick: (b) =>
        b.data.map((m: { id: string }) => m.id).filter((id: string) => compatible || /^(gpt-|o\d|chatgpt-)/.test(id)),
    }),

    generate: ({ apiKey, model, baseUrl }, req, jsonSchema) => ({
      url: `${base(baseUrl)}/chat/completions`,
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: {
        model,
        // newer OpenAI models refuse max_tokens; compatible servers mostly only know max_tokens
        ...(compatible ? { max_tokens: req.maxTokens } : { max_completion_tokens: req.maxTokens + (thinks(model) ? THINKING_ROOM : 0) }),
        messages: [
          { role: "system", content: req.system },
          {
            role: "user",
            content: req.images?.length
              ? [
                  { type: "text", text: req.prompt },
                  ...req.images.map((i) => ({ type: "image_url", image_url: { url: `data:${i.mediaType};base64,${i.base64}` } })),
                ]
              : req.prompt,
          },
        ],
        ...(req.tools?.length && {
          tools: req.tools.map((t) => ({
            type: "function",
            function: { name: t.name, description: t.description, parameters: jsonSchema(t) },
          })),
        }),
      },
    }),

    parse: (b) => {
      const { message, finish_reason } = b.choices[0];
      const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((c: { function: { name: string; arguments: string } }) => {
        let args: unknown;
        try {
          args = JSON.parse(c.function.arguments || "{}");
        } catch {
          args = undefined;
        }
        return { name: c.function.name, args };
      });
      return {
        text: message.content ?? "",
        toolCalls,
        usage: { input: b.usage?.prompt_tokens ?? 0, output: b.usage?.completion_tokens ?? 0 },
        truncated: finish_reason === "length",
      };
    },

    next: (request, b) => {
      const body = request.body as { messages: unknown[] };
      const { content, tool_calls = [] } = b.choices[0].message;
      return {
        ...request,
        body: {
          ...body,
          messages: [
            ...body.messages,
            { role: "assistant", content, tool_calls },
            ...tool_calls.map((c: { id: string }) => ({ role: "tool", tool_call_id: c.id, content: DONE })),
          ],
        },
      };
    },
  };
}
