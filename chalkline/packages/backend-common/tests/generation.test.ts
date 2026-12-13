import { test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { JWT_ALGORITHM, JWT_SECRET } from "../src/index.js";
import { isGeneratedBy, lookOf, MAX_GENERATION_SHAPES, mintGeneration } from "../src/generation.js";

const owner = "user-a";
const roomId = "7";
const rect = { type: "rect", data: { x: 0, y: 0, width: 160, height: 80, color: "blue" } };
const text = { type: "text", data: { x: 52, y: 28, text: "Client", fontSize: 20, fontFamily: "system-ui", color: "ink" } };
const arrow = { type: "arrow", data: { points: [{ x: 166, y: 40 }, { x: 274, y: 40 }], color: "ink" } };
const circle = { type: "circle", data: { centerX: 400, centerY: 40, radius: 30, color: "green" } };
const shapes = [rect, text, arrow, circle];

/** Where the browser puts a drawing: the same shapes, somewhere else. */
function moved({ type, data }: { type: string; data: Record<string, any> }, dx: number, dy: number) {
  if (data.points) return { type, data: { ...data, points: data.points.map((p: any) => ({ x: p.x + dx, y: p.y + dy })) } };
  if ("centerX" in data) return { type, data: { ...data, centerX: data.centerX + dx, centerY: data.centerY + dy } };
  return { type, data: { ...data, x: data.x + dx, y: data.y + dy } };
}

test("a shape of the generation, sent by its owner into its room, is AI-made, wherever it was put", () => {
  const { ids, ticket } = mintGeneration({ owner, roomId, shapes });
  assert.equal(ids.length, 4);
  ids.forEach((shapeId, i) => {
    assert.ok(isGeneratedBy(ticket, { owner, roomId, shapeId, shape: shapes[i]! }));
    assert.ok(isGeneratedBy(ticket, { owner, roomId, shapeId, shape: moved(shapes[i]!, -1234, 567) }));
  });
});

test("a made image is a generation of one: moved it passes, another picture or size doesn't", () => {
  const image = { type: "image", data: { x: 0, y: 0, width: 480, height: 480, hash: "ab".repeat(32), color: "ink" } };
  const { ids, ticket } = mintGeneration({ owner, roomId, shapes: [image] });
  const check = (shape: object) => isGeneratedBy(ticket, { owner, roomId, shapeId: ids[0]!, shape: shape as typeof image });
  assert.ok(check(moved(image, 300, -40)));
  assert.equal(check({ type: "image", data: { ...image.data, hash: "cd".repeat(32) } }), false);
  assert.equal(check({ type: "image", data: { ...image.data, width: 960 } }), false);
});

test("refused: a shape that no longer looks as generated, or another slot's shape", () => {
  const { ids, ticket } = mintGeneration({ owner, roomId, shapes });
  const check = (i: number, shape: object) => isGeneratedBy(ticket, { owner, roomId, shapeId: ids[i]!, shape: shape as typeof rect });
  assert.equal(check(1, { type: "text", data: { ...text.data, text: "Something else" } }), false);
  assert.equal(check(0, { type: "rect", data: { ...rect.data, width: 161 } }), false);
  assert.equal(check(0, { type: "rect", data: { ...rect.data, color: "red" } }), false);
  assert.equal(check(0, { type: "rect", data: { ...rect.data, kind: "cylinder" } }), false);
  assert.equal(check(0, { type: "circle", data: { centerX: 0, centerY: 0, radius: 80, color: "blue" } }), false);
  assert.equal(check(2, { type: "arrow", data: { ...arrow.data, points: [{ x: 166, y: 40 }, { x: 274, y: 400 }] } }), false);
  assert.equal(check(2, { type: "line", data: arrow.data }), false);
  assert.equal(check(0, text), false);
});

test("refused: another user, another room, or an id the generation never minted", () => {
  const { generationId, ids, ticket } = mintGeneration({ owner, roomId, shapes: [rect, rect] });
  const other = mintGeneration({ owner, roomId, shapes: [rect, rect] });
  const shapeId = ids[0]!;
  const shape = rect;
  assert.equal(isGeneratedBy(ticket, { owner: "user-b", roomId, shapeId, shape }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId: "8", shapeId, shape }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: `${generationId}:2`, shape }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: `${generationId}:01`, shape }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: other.ids[0]!, shape }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: "plain-uuid", shape }), false);
});

test("refused: tampered, expired, or a session token passed off as a ticket", () => {
  const { ids, ticket } = mintGeneration({ owner, roomId, shapes: [rect] });
  const shapeId = ids[0]!;
  const shape = rect;
  const tampered = ticket.slice(0, -2) + (ticket.endsWith("A") ? "BB" : "AA");
  assert.equal(isGeneratedBy(tampered, { owner, roomId, shapeId, shape }), false);

  const gen = shapeId.split(":")[0];
  const looks = lookOf(rect);
  const expired = jwt.sign({ gen, owner, roomId, looks, exp: Math.floor(Date.now() / 1000) - 10 }, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    audience: "generation",
  });
  assert.equal(isGeneratedBy(expired, { owner, roomId, shapeId, shape }), false);

  const session = jwt.sign({ userId: owner, username: "a", gen, owner, roomId, looks }, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
  });
  assert.equal(isGeneratedBy(session, { owner, roomId, shapeId, shape }), false);
});

test("a ticket carries no userId, so it cannot pass as a session token", () => {
  const { ticket } = mintGeneration({ owner, roomId, shapes: [rect] });
  const decoded = jwt.verify(ticket, JWT_SECRET, { algorithms: [JWT_ALGORITHM], audience: "generation" });
  assert.equal(typeof decoded === "object" && "userId" in decoded, false);
});

test("a generation must hold at least one shape and no more than the cap", () => {
  assert.throws(() => mintGeneration({ owner, roomId, shapes: [] }));
  assert.throws(() => mintGeneration({ owner, roomId, shapes: Array.from({ length: MAX_GENERATION_SHAPES + 1 }, () => rect) }));
});
