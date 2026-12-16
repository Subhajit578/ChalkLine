import type { Generation, GenerateRequest, ImageInput, ToolCall } from "../types";
import { ASK_SYSTEM, BRAINSTORM_SYSTEM, CRITIQUE_SYSTEM, DESCRIBE_SYSTEM, PICK_SYSTEM, SUMMARY_SYSTEM } from "../prompts";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { readDimensions } from "@repo/backend-common/imageSize";

export const MOCK_VALID_KEY = "mock-valid-key-for-development";
export const MOCK_MODELS = ["mock-image", "mock-large", "mock-small"];

/** A 512-pixel square PNG in a colour the prompt names (else one picked from it), for the mock's images. */
export function mockImage(prompt: string): Buffer {
  const colours: Record<string, number[]> = { red: [224, 49, 49], blue: [25, 113, 194], green: [47, 158, 68], amber: [240, 140, 0], violet: [112, 72, 232] };
  const named = Object.keys(colours).find((c) => prompt.toLowerCase().includes(c));
  const sum = Array.from(prompt).reduce((n, ch) => n + ch.codePointAt(0)!, 0);
  const rgb = colours[named ?? Object.keys(colours)[sum % 5]!]!;
  const size = 512;
  const row = Buffer.from([0, ...Array.from({ length: size }, () => rgb).flat()]);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    // the prompt's hash, so each prompt makes its own picture
    chunk("tEXt", Buffer.from(`Comment\0${createHash("sha256").update(prompt).digest("hex")}`, "latin1")),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// words the mock treats as meaning the same, so a test can match by meaning with no word in common
const STAND_INS: [RegExp, string][] = [
  [/\bthrottling\b/g, "rate limiting"],
  [/\blogin\b/g, "sign in"],
];

/**
 * A vector for each text: every word adds or takes 1 at ten places picked
 * by its hash, so texts that share words sit close, texts that share none
 * sit near a right angle however long they are, and the same text always
 * gives the same vector. A text with no words counts as one word, as a
 * vector of nothing has no direction to compare.
 */
export function mockEmbed(texts: string[], dims: number): number[][] {
  return texts.map((text) => {
    const vector = new Array<number>(dims).fill(0);
    const said = STAND_INS.reduce((t, [from, to]) => t.replace(from, to), text.normalize("NFKC").toLowerCase());
    for (const word of said.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [said]) {
      const hash = createHash("sha256").update(word).digest();
      for (let i = 0; i < 30; i += 3) vector[hash.readUInt16BE(i) % dims]! += hash[i + 2]! & 1 ? 1 : -1;
    }
    return vector;
  });
}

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

// asked to brainstorm, launch risks in three themes; one colour isn't in the palette, so it's mapped
const NOTES: ToolCall[] = [
  {
    name: "sticky_notes",
    args: {
      groups: [
        { title: "Technical", color: "blue", notes: ["Servers buckle on launch day", "Payments fail in some countries", "Data migration loses records"] },
        { title: "People", color: "green", notes: ["Support team swamped", "Key engineer away that week"] },
        { title: "Market", color: "yellow", notes: ["A rival launches first", "Too pricey for students"] },
      ],
    },
  },
];

// asked for a wireframe, a phone app's login screen leading to its home screen, and back on signing out
const WIREFRAME: ToolCall[] = [
  {
    name: "wireframe",
    args: {
      device: "phone",
      screens: [
        {
          id: "login",
          title: "Log in",
          header: "Acme",
          body: [
            { type: "heading", text: "Welcome back" },
            { type: "text", text: "Sign in to see what your team has been up to." },
            { type: "input", text: "Email" },
            { type: "password" },
            { type: "button", text: "Sign in", primary: true },
            { type: "link", text: "Forgot password?" },
          ],
        },
        {
          id: "home",
          title: "Home",
          header: "Acme",
          nav: ["Home", "Search", "Profile"],
          body: [
            { type: "search" },
            { type: "image", text: "Team photo" },
            { type: "heading", text: "Latest" },
            { type: "list", items: ["Design review at 3pm", "New comment on Roadmap", "Ada joined the team"] },
            { type: "row", parts: [{ type: "button", text: "Sign out" }, { type: "button", text: "New post", primary: true }] },
          ],
        },
      ],
      links: [
        { from: "login", to: "home", label: "Sign in" },
        { from: "home", to: "login", label: "Sign out" },
      ],
    },
  },
];

// asked for a dashboard or anything on a desktop, one screen with a sidebar, a row of figures and a chart
const DASHBOARD: ToolCall[] = [
  {
    name: "wireframe",
    args: {
      device: "desktop",
      screens: [
        {
          title: "Dashboard",
          header: "Acme Analytics",
          nav: ["Overview", "Reports", "Customers", "Settings"],
          body: [
            { type: "heading", text: "This week" },
            { type: "tabs", items: ["Revenue", "Orders", "Visitors"] },
            {
              type: "row",
              parts: [
                { type: "card", text: "$12,400", items: ["Revenue, up 8%"] },
                { type: "card", text: "320", items: ["Orders"] },
                { type: "card", text: "4.1%", items: ["Conversion"] },
              ],
            },
            { type: "chart", text: "Revenue by day" },
            { type: "row", parts: [{ type: "button", text: "Export CSV" }, { type: "button", text: "Share", primary: true }] },
          ],
        },
      ],
    },
  },
];

const TIDY: ToolCall[] = [
  { name: "align", args: { edge: "middle" } },
  { name: "distribute", args: { axis: "horizontal" } },
];

const TITLE: ToolCall[] = [{ name: "set_title", args: { title: "Mock board" } }];

// spelling: a few slips it knows; translating: every item, marked with the language
const SLIPS: Record<string, string> = { teh: "the", recieve: "receive", adress: "address" };
function wordCalls(prompt: string): ToolCall[] {
  const language = prompt.match(/^Translate into: (".*")$/m)?.[1];
  const items = [...prompt.matchAll(/^\[(\d+)\] (".*")$/gm)].map((m) => ({ ref: m[1]!, text: JSON.parse(m[2]!) as string }));
  return items.flatMap(({ ref, text }) => {
    const changed = language ? `[${JSON.parse(language)}] ${text}` : text.replace(/\b(teh|recieve|adress)\b/gi, (w) => SLIPS[w.toLowerCase()]!);
    return changed === text ? [] : [{ name: "set_text", args: { ref, text: changed } }];
  });
}

const ROW: ToolCall[] = [0, 1, 2].map((i) => ({
  name: "add_rect",
  args: { x: i * 140, y: 0, width: 100, height: 60, color: "ink" },
}));

/** A scripted model: no network, no key, the same answer every time. mock-small ignores tools, like a weak model. */
export function mockGenerate(req: GenerateRequest, model: string): Generation {
  const names = new Set(model === "mock-small" ? [] : req.tools?.map((t) => t.name));
  const toolCalls =
    names.has("sticky_notes") && req.system === BRAINSTORM_SYSTEM ? brainstormCalls(req.prompt)
    : names.has("wireframe") && /dashboard|desktop/i.test(req.prompt) ? DASHBOARD
    : names.has("wireframe") && /wireframe|screen|mockup/i.test(req.prompt) ? WIREFRAME
    : names.has("sticky_notes") && /brainstorm|sticky note/i.test(req.prompt) ? NOTES
    : names.has("sequence") && /sequence/i.test(req.prompt) ? SEQUENCE
    : names.has("tree") && /mind map/i.test(req.prompt) ? MIND
    : names.has("tree") && /org chart/i.test(req.prompt) ? ORG
    : names.has("flowchart") && /flow/i.test(req.prompt) ? FLOW
    : names.has("connect") ? DIAGRAM
    : names.has("align") ? TIDY
    : names.has("set_title") ? TITLE
    : names.has("set_text") ? wordCalls(req.prompt)
    : names.has("annotate") ? annotateCalls(req.prompt)
    : names.has("write_text") ? handwritingCalls(req.images?.length ?? 0)
    : names.has("add_rect") ? ROW
    : [];
  const text =
    toolCalls.length ? ""
    : req.system === DESCRIBE_SYSTEM ? describe(req.images)
    : (ANSWERS.get(req.system)?.(req.prompt) ?? (req.images?.length ? "red" : "ready"));
  return { text, toolCalls, usage: { input: req.prompt.length, output: toolCalls.length * 20 + text.length } };
}

// three parts down the diagonal of the picture, in the pixels the prompt gives
function annotateCalls(prompt: string): ToolCall[] {
  const [, w = "300", h = "300"] = prompt.match(/The image is (\d+)×(\d+) pixels/) ?? [];
  const [W, H] = [Number(w), Number(h)];
  const third = (i: number): number[] => [(i * W) / 3, (i * H) / 3, ((i + 1) * W) / 3, ((i + 1) * H) / 3];
  return [{ name: "annotate", args: { parts: ["Top left corner", "Centre", "Bottom right corner"].map((label, i) => ({ label, box: third(i) })) } }];
}

// every picture read as "Mock note N"; given three or more it finds no words in the last, so a note left alone can be tested
function handwritingCalls(pictures: number): ToolCall[] {
  return Array.from({ length: pictures >= 3 ? pictures - 1 : pictures }, (_, i) => ({ name: "write_text", args: { ref: String(i + 1), text: `Mock note ${i + 1}` } }));
}

// a description naming the picture's size, so a test can tell it saw the picture it was sent
function describe(images: ImageInput[] = []): string {
  const size = images[0] && readDimensions(Buffer.from(images[0].base64, "base64"));
  return size ? `A test picture, ${size.width} by ${size.height} pixels.` : "A test picture.";
}

/** The boxes on the board the model was shown, by name. */
const boxesOn = (prompt: string) => [...prompt.matchAll(/^n\d+ ("(?:[^"\\]|\\.)*")/gm)].map((m) => JSON.parse(m[1]!) as string);
const imagesOn = (prompt: string) => [...prompt.matchAll(/^n\d+ image ("(?:[^"\\]|\\.)*"|\(not described\))/gm)].map((m) => (m[1]!.startsWith('"') ? (JSON.parse(m[1]!) as string) : m[1]!));

// asked to brainstorm about a board, a note on each box it was shown, under the topic, so a test can see both reached it
function brainstormCalls(prompt: string): ToolCall[] {
  const names = boxesOn(prompt).slice(0, 6);
  const topic = prompt.match(/^Brainstorm: (.*)$/m)?.[1];
  const notes = names.length ? names.map((name) => `What if ${name} fails?`) : ["Start with a first box"];
  return [{ name: "sticky_notes", args: { groups: [{ ...(topic && { title: topic }), color: "amber", notes }] } }];
}

// answers that show what reached the model: the board's boxes, or what checking the board found
const ANSWERS = new Map<string, (prompt: string) => string>([
  [ASK_SYSTEM, (prompt) => {
    const names = boxesOn(prompt);
    const images = imagesOn(prompt);
    const boxes = names.length ? `This board has ${names.length} box${names.length === 1 ? "" : "es"}: ${names.join(", ")}.` : "This board has no boxes.";
    return images.length ? `${boxes} Images: ${images.join(", ")}` : boxes;
  }],
  [SUMMARY_SYSTEM, (prompt) => `This board shows ${boxesOn(prompt).join(", ") || "no boxes"}.`],
  // a question (a ? at the end, or a question word first) is ask unless it says draw; a tidy word with shapes selected is tidy; anything else is draw
  [PICK_SYSTEM, (prompt) => {
    const message = JSON.parse(prompt.slice(prompt.indexOf("Message: ") + "Message: ".length)) as string;
    if (prompt.startsWith("Two or more") && /\b(tidy|align|line (them|these) up|space)\b/i.test(message)) return "tidy";
    return /(\?\s*$|^(what|why|how|who|which|is|are|does|explain|summari[sz]e|critique|tell)\b)/i.test(message) && !/\bdraw\b/i.test(message) ? "ask" : "draw";
  }],
  [CRITIQUE_SYSTEM, (prompt) => {
    const found = prompt.split("Found by checking the board:\n")[1]?.split("\n\n")[0];
    return found ? `Checking the board found:\n${found}` : "Nothing stands out on this board.";
  }],
]);
