import { test } from "node:test";
import assert from "node:assert/strict";
import { diagramOf, type Diagram } from "../../draw/diagram.ts";
import { toMermaid } from "../../draw/mermaid.ts";
import { boxOf, flow, group, mind, mixed, org, sequence } from "./board.ts";

const mermaid = (d: Diagram) => toMermaid(d).text.replace(/\n$/, "").split("\n");
const of = (shapes: Parameters<typeof diagramOf>[0]) => mermaid(diagramOf(shapes, boxOf));
const empty = (): Diagram => ({ nodes: [], links: [], sequences: [], loose: [], words: [], other: { freehand: 0 } });

test("a flowchart: each shape its Mermaid shape, Yes and No on their arrows", () => {
  assert.deepEqual(of(flow()), [
    "flowchart TD",
    '  n1(("Start"))',
    '  n2[/"Enter password"/]',
    '  n3{"Valid?"}',
    '  n4["Signed in"]',
    '  n5(("End"))',
    "  n1 --> n2",
    "  n2 --> n3",
    '  n3 -->|"Yes"| n4',
    '  n3 -->|"No"| n2',
    "  n4 --> n5",
  ]);
});

test("a group is a subgraph holding its steps, written before any link so they land inside it", () => {
  assert.deepEqual(of(group()), [
    "flowchart LR",
    '  subgraph n1 ["Checkout"]',
    '    n2["Cart"]',
    '    n3["Pay"]',
    "  end",
    '  n4["Done"]',
    "  n2 --> n3",
    "  n3 --> n4",
  ]);
});

test("an org chart is a top-down flowchart of plain lines; a name of two lines breaks with <br>", () => {
  assert.deepEqual(of(org()), ["flowchart TD", '  n1["Ada Park<br>CEO"]', '  n2["CTO"]', '  n3["COO"]', '  n4["Web team"]', "  n1 --- n2", "  n1 --- n3", "  n2 --- n4"]);
});

test("a mind map reads clockwise from its topic", () => {
  assert.deepEqual(of(mind()), [
    "mindmap",
    '  n1(("Food"))',
    '    n2("Fruit")',
    '      n4("Apple")',
    '      n5("Pear")',
    '      n6("Plum")',
    '    n3("Veg")',
    '      n7("Kale")',
    '      n8("Leek")',
    '      n9("Okra")',
  ]);
});

test("a sequence diagram: participants by name, replies dashed, a message to itself", () => {
  assert.deepEqual(of(sequence(["Shopper", "API", "Bank"])), [
    "sequenceDiagram",
    "  participant p1 as Shopper",
    "  participant p2 as API",
    "  participant p3 as Bank",
    "  p1->>p2: Order",
    "  p2->>p3: Charge",
    "  p3->>p2: OK",
    "  p2->>p2: Save",
  ]);
  const replied = sequence(["Shopper", "API", "Bank"]).map((s) => (s.id === "m3" ? { ...s, dashed: true } : s));
  assert.equal(of(replied)[6], "  p3-->>p2: OK");
});

test("board text can't break out of a label: quotes, #, &, tags and backticks become #codes;", () => {
  const d: Diagram = {
    ...empty(),
    nodes: [
      { id: "a", ref: "n1", name: 'Say "hi" & <b>#1</b> `x`', shape: "box", parent: null, x: 0, y: 0 },
      { id: "b", ref: "n2", name: "", shape: "triangle", parent: null, x: 0, y: 100 },
    ],
    links: [{ id: "l", from: "n1", to: "n2", label: 'a|b "c"', directed: false, dashed: true }],
  };
  assert.deepEqual(mermaid(d), [
    "flowchart TD",
    '  n1["Say #34;hi#34; #38; #60;b#62;#35;1#60;/b#62; #96;x#96;"]',
    '  n2[" "]',
    '  n1 -.-|"a|b #34;c#34;"| n2',
  ]);
});

test("in a sequence diagram, which isn't quoted, anything but words and plain marks becomes a #code;", () => {
  const d: Diagram = {
    ...empty(),
    sequences: [{
      participants: [
        { id: "a", ref: "n1", name: "Web-app, v2", shape: "box", parent: null, x: 0, y: 0 },
        { id: "b", ref: "n2", name: "", shape: "box", parent: null, x: 100, y: 0 },
      ],
      messages: [
        { id: "m", from: 0, to: 1, label: "id=5; #1 %% a\nb", reply: false },
        { id: "r", from: 1, to: 1, label: "", reply: true },
      ],
    }],
  };
  assert.deepEqual(mermaid(d), [
    "sequenceDiagram",
    "  participant p1 as Web#45;app#44; v2",
    "  participant p2",
    "  p1->>p2: id#61;5#59; #35;1 #37;#37; a<br>b",
    "  p2-->>p2:  ",
  ]);
});

test("what's left out comes back with the text, and nothing to write is empty text", () => {
  const all = toMermaid(diagramOf(mixed(), boxOf));
  assert.equal(all.text.split("\n")[0], "flowchart TD");
  assert.equal(all.leftOut.length, 5);
  assert.deepEqual(toMermaid(empty()), { text: "", leftOut: [] });
});
