import { test } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { JWT_ALGORITHM, JWT_SECRET } from "./index.js";
import { isGeneratedBy, mintGeneration } from "./generation.js";

const owner = "user-a";
const roomId = "7";

test("a shape of the generation, sent by its owner into its room, is AI-made", () => {
  const { ids, ticket } = mintGeneration({ owner, roomId, count: 3 });
  assert.equal(ids.length, 3);
  for (const shapeId of ids) assert.ok(isGeneratedBy(ticket, { owner, roomId, shapeId }));
});

test("refused: another user, another room, or an id the generation never minted", () => {
  const { generationId, ids, ticket } = mintGeneration({ owner, roomId, count: 2 });
  const other = mintGeneration({ owner, roomId, count: 2 });
  const shapeId = ids[0]!;
  assert.equal(isGeneratedBy(ticket, { owner: "user-b", roomId, shapeId }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId: "8", shapeId }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: `${generationId}:2` }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: `${generationId}:01` }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: other.ids[0]! }), false);
  assert.equal(isGeneratedBy(ticket, { owner, roomId, shapeId: "plain-uuid" }), false);
});

test("refused: tampered, expired, or a session token passed off as a ticket", () => {
  const { ids, ticket } = mintGeneration({ owner, roomId, count: 1 });
  const shapeId = ids[0]!;
  const tampered = ticket.slice(0, -2) + (ticket.endsWith("A") ? "BB" : "AA");
  assert.equal(isGeneratedBy(tampered, { owner, roomId, shapeId }), false);

  const gen = shapeId.split(":")[0];
  const expired = jwt.sign({ gen, owner, roomId, count: 1, exp: Math.floor(Date.now() / 1000) - 10 }, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    audience: "generation",
  });
  assert.equal(isGeneratedBy(expired, { owner, roomId, shapeId }), false);

  const session = jwt.sign({ userId: owner, username: "a", gen, owner, roomId, count: 1 }, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
  });
  assert.equal(isGeneratedBy(session, { owner, roomId, shapeId }), false);
});

test("a ticket carries no userId, so it cannot pass as a session token", () => {
  const { ticket } = mintGeneration({ owner, roomId, count: 1 });
  const decoded = jwt.verify(ticket, JWT_SECRET, { algorithms: [JWT_ALGORITHM], audience: "generation" });
  assert.equal(typeof decoded === "object" && "userId" in decoded, false);
});

test("a generation must hold at least one shape and no more than the cap", () => {
  assert.throws(() => mintGeneration({ owner, roomId, count: 0 }));
  assert.throws(() => mintGeneration({ owner, roomId, count: 501 }));
});
