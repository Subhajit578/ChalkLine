import type { Generation, GenerateRequest, ToolCall } from "../types";

export const MOCK_VALID_KEY = "mock-valid-key-for-development";
export const MOCK_MODELS = ["mock-large", "mock-small"];

const DIAGRAM: ToolCall[] = [
  { name: "add_rect", args: { id: "client", x: 0, y: 0, width: 160, height: 80, color: "blue", label: "Client" } },
  { name: "add_rect", args: { id: "api", x: 280, y: 0, width: 160, height: 80, color: "green", label: "API" } },
  { name: "connect", args: { from: "client", to: "api", color: "ink" } },
];

// asked for a flow, it draws one with a loop back
const FLOW: ToolCall[] = [
  {
    name: "flowchart",
    args: {
      nodes: [
        { id: "start", label: "Start", kind: "start" },
        { id: "enter", label: "Enter password", kind: "input" },
        { id: "valid", label: "Valid?", kind: "decision" },
        { id: "in", label: "Signed in", kind: "step" },
        { id: "end", label: "End", kind: "end" },
      ],
      edges: [
        { from: "start", to: "enter" },
        { from: "enter", to: "valid" },
        { from: "valid", to: "in", label: "Yes" },
        { from: "valid", to: "enter", label: "No" },
        { from: "in", to: "end" },
      ],
    },
  },
];

// asked for an org chart, a small company; one person's label runs to two lines
const ORG: ToolCall[] = [
  {
    name: "tree",
    args: {
      style: "org",
      nodes: [
        { id: "ceo", label: "Ada Park\nCEO" },
        { id: "cto", label: "CTO", parent: "ceo" },
        { id: "coo", label: "COO", parent: "ceo" },
        { id: "cfo", label: "CFO", parent: "ceo" },
        { id: "web", label: "Web team", parent: "cto" },
        { id: "data", label: "Data team", parent: "cto" },
        { id: "ops", label: "Operations", parent: "coo" },
      ],
    },
  },
];

// asked for a mind map, machine learning, with branches of different sizes
const MIND: ToolCall[] = [
  {
    name: "tree",
    args: {
      style: "mind",
      nodes: [
        { id: "ml", label: "Machine learning" },
        { id: "sup", label: "Supervised", parent: "ml" },
        { id: "uns", label: "Unsupervised", parent: "ml" },
        { id: "rl", label: "Reinforcement", parent: "ml" },
        { id: "tools", label: "Tools", parent: "ml" },
        { id: "reg", label: "Regression", parent: "sup" },
        { id: "cls", label: "Classification", parent: "sup" },
        { id: "clu", label: "Clustering", parent: "uns" },
        { id: "py", label: "Python", parent: "tools" },
        { id: "torch", label: "PyTorch", parent: "tools" },
      ],
    },
  },
];

// asked for a sequence, a checkout: replies come back dashed, and the API saves the order itself
const SEQUENCE: ToolCall[] = [
  {
    name: "sequence",
    args: {
      participants: [
        { id: "shopper", label: "Shopper" },
        { id: "web", label: "Web app" },
        { id: "api", label: "API" },
        { id: "pay", label: "Payments" },
      ],
      messages: [
        { from: "shopper", to: "web", label: "Check out" },
        { from: "web", to: "api", label: "POST /orders" },
        { from: "api", to: "pay", label: "Charge card" },
        { from: "pay", to: "api", label: "Approved", reply: true },
        { from: "api", to: "api", label: "Save order" },
        { from: "api", to: "web", label: "201 Created", reply: true },
        { from: "web", to: "shopper", label: "Show receipt", reply: true },
      ],
    },
  },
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
  const toolCalls =
    names.has("sequence") && /sequence/i.test(req.prompt) ? SEQUENCE
    : names.has("tree") && /mind map/i.test(req.prompt) ? MIND
    : names.has("tree") && /org chart/i.test(req.prompt) ? ORG
    : names.has("flowchart") && /flow/i.test(req.prompt) ? FLOW
    : names.has("connect") ? DIAGRAM
    : names.has("align") ? TIDY
    : names.has("add_rect") ? ROW
    : [];
  const text = toolCalls.length ? "" : req.images?.length ? "red" : "ready";
  return { text, toolCalls, usage: { input: req.prompt.length, output: toolCalls.length * 20 + text.length } };
}
