import type { Generation, GenerateRequest, ToolCall } from "../types";

export const MOCK_VALID_KEY = "mock-valid-key-for-development";
export const MOCK_MODELS = ["mock-large", "mock-small"];

const DIAGRAM: ToolCall[] = [
  { name: "add_rect", args: { x: 0, y: 0, width: 160, height: 80, color: "blue" } },
  { name: "add_text", args: { x: 52, y: 28, text: "Client", color: "ink" } },
  { name: "add_arrow", args: { from: { x: 160, y: 40 }, to: { x: 280, y: 40 }, color: "ink" } },
  { name: "add_rect", args: { x: 280, y: 0, width: 160, height: 80, color: "green" } },
  { name: "add_text", args: { x: 342, y: 28, text: "API", color: "ink" } },
];

const ROW: ToolCall[] = [0, 1, 2].map((i) => ({
  name: "add_rect",
  args: { x: i * 140, y: 0, width: 100, height: 60, color: "ink" },
}));

/** A scripted model: no network, no key, the same answer every time. mock-small ignores tools, like a weak model. */
export function mockGenerate(req: GenerateRequest, model: string): Generation {
  const names = new Set(model === "mock-small" ? [] : req.tools?.map((t) => t.name));
  const toolCalls = names.has("add_text") && names.has("add_arrow") ? DIAGRAM : names.has("add_rect") ? ROW : [];
  const text = toolCalls.length ? "" : req.images?.length ? "red" : "ready";
  return { text, toolCalls, usage: { input: req.prompt.length, output: toolCalls.length * 20 + text.length } };
}
