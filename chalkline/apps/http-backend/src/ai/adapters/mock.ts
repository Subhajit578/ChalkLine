import type { Generation, GenerateRequest, ToolCall } from "../types";

export const MOCK_VALID_KEY = "mock-valid-key-for-development";
export const MOCK_MODELS = ["mock-large", "mock-small"];

const DIAGRAM: ToolCall[] = [
  { name: "add_rect", args: { id: "client", x: 0, y: 0, width: 160, height: 80, color: "blue", label: "Client" } },
  { name: "add_rect", args: { id: "api", x: 280, y: 0, width: 160, height: 80, color: "green", label: "API" } },
  { name: "connect", args: { from: "client", to: "api", color: "ink" } },
];

const TIDY: ToolCall[] = [
  { name: "align", args: { edge: "middle" } },
  { name: "distribute", args: { axis: "horizontal" } },
];

const ROW: ToolCall[] = [0, 1, 2].map((i) => ({
  name: "add_rect",
  args: { x: i * 140, y: 0, width: 100, height: 60, color: "ink" },
}));

/** A scripted model: no network, no key, the same answer every time. mock-small ignores tools, like a weak model. */
export function mockGenerate(req: GenerateRequest, model: string): Generation {
  const names = new Set(model === "mock-small" ? [] : req.tools?.map((t) => t.name));
  const toolCalls = names.has("connect") ? DIAGRAM : names.has("align") ? TIDY : names.has("add_rect") ? ROW : [];
  const text = toolCalls.length ? "" : req.images?.length ? "red" : "ready";
  return { text, toolCalls, usage: { input: req.prompt.length, output: toolCalls.length * 20 + text.length } };
}
