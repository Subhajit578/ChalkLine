import { test } from "node:test";
import assert from "node:assert/strict";
import { diagramOf, type Diagram } from "../../draw/diagram.ts";
import { toPlantUml } from "../../draw/plantuml.ts";
import { boxOf, flow, group, mind, org, sequence } from "./board.ts";

const plantuml = (d: Diagram) => toPlantUml(d).text.replace(/\n$/, "").split("\n");
const of = (shapes: Parameters<typeof diagramOf>[0]) => plantuml(diagramOf(shapes, boxOf));
const empty = (): Diagram => ({ nodes: [], links: [], sequences: [], loose: [], words: [], other: { freehand: 0 } });

test("a flowchart: the nearest element for each shape, Yes and No on their arrows", () => {
  assert.deepEqual(of(flow()), [
    "@startuml",
    "top to bottom direction",
    'usecase "Start" as n1',
    'rectangle "Enter password" as n2 <<input/output>>',
    'hexagon "Valid?" as n3',
    'rectangle "Signed in" as n4',
    'usecase "End" as n5',
    "n1 --> n2",
    "n2 --> n3",
    "n3 --> n4 : Yes",
    "n3 --> n2 : No",
    "n4 --> n5",
    "@enduml",
  ]);
});

test("a group is a rectangle holding its steps", () => {
  assert.deepEqual(of(group()), [
    "@startuml",
    "left to right direction",
    'rectangle "Checkout" as n1 {',
    '  rectangle "Cart" as n2',
    '  rectangle "Pay" as n3',
    "}",
    'rectangle "Done" as n4',
    "n2 --> n3",
    "n3 --> n4",
    "@enduml",
  ]);
});

test("an org chart is a work breakdown, children left to right; a name of two lines goes between : and ;", () => {
  assert.deepEqual(of(org()), ["@startwbs", "*:Ada Park", "CEO;", "** CTO", "*** Web team", "** COO", "@endwbs"]);
});

test("a mind map keeps both sides: + to the right, - to the left", () => {
  assert.deepEqual(of(mind()), [
    "@startmindmap",
    "+ Food",
    "++ Fruit",
    "+++ Apple",
    "+++ Pear",
    "+++ Plum",
    "-- Veg",
    "--- Kale",
    "--- Leek",
    "--- Okra",
    "@endmindmap",
  ]);
});

test("a sequence diagram: participants by name, replies dashed, a message to itself", () => {
  const replied = sequence(["Shopper", "API", "Bank"]).map((s) => (s.id === "m3" ? { ...s, dashed: true } : s));
  assert.deepEqual(of(replied), [
    "@startuml",
    'participant "Shopper" as p1',
    'participant "API" as p2',
    'participant "Bank" as p3',
    "p1 -> p2 : Order",
    "p2 -> p3 : Charge",
    "p3 --> p2 : OK",
    "p2 -> p2 : Save",
    "@enduml",
  ]);
});

test("board text can't break out: quotes, tags, backslashes and tildes become <U+…>, markup and comments are escaped", () => {
  const d: Diagram = {
    ...empty(),
    nodes: [
      { id: "a", ref: "n1", name: 'Say "hi" <img:http://x/y.png> C:\\new ~ok', shape: "box", parent: null, x: 0, y: 0 },
      { id: "b", ref: "n2", name: "**bold** and/'not a comment'", shape: "cylinder", parent: null, x: 0, y: 100 },
    ],
    links: [{ id: "l", from: "n1", to: "n2", label: "two\nlines -- here", directed: true, dashed: true }],
  };
  assert.deepEqual(plantuml(d), [
    "@startuml",
    "top to bottom direction",
    'rectangle "Say <U+0022>hi<U+0022> <U+003C>img:http:~//x/y.png> C:<U+005C>new <U+007E>ok" as n1',
    'database "~**bold~** and/<U+0027>not a comment\'" as n2',
    "n1 ..> n2 : two\\nlines ~-- here",
    "@enduml",
  ]);
});

test("an empty name still makes an element, and a mind map node of several lines keeps its ; escaped", () => {
  const d: Diagram = {
    ...empty(),
    nodes: [
      { id: "t", ref: "n1", name: "", shape: "circle", parent: null, x: 0, y: 0 },
      { id: "r", ref: "n2", name: "one;\ntwo", shape: "box", parent: null, x: 100, y: 0 },
      { id: "l", ref: "n3", name: "left", shape: "box", parent: null, x: -100, y: 0 },
    ],
    links: [
      { id: "a", from: "n1", to: "n2", label: "", directed: false, dashed: false },
      { id: "b", from: "n1", to: "n3", label: "", directed: false, dashed: false },
    ],
  };
  assert.deepEqual(plantuml(d), ["@startmindmap", "+ <U+00A0>", "++:one<U+003B>", "two;", "-- left", "@endmindmap"]);
});
