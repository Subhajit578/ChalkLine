/**
 * Generation tickets: how the WebSocket server knows a shape came from an AI
 * generation without believing the client.
 *
 * The HTTP server mints the generation - its id, the ids of every shape in it,
 * and a ticket signed with the secret both servers share, holding what each
 * shape looks like. The client sends each shape with the ticket, and the
 * socket server credits the shape to ChalkLine AI only when the ticket checks
 * out and the shape still looks as generated. No database lookup.
 *
 * Signed with JWT_SECRET, the same key as session tokens, so the two must never
 * be mistaken for each other:
 *  - a ticket has no `userId` claim (it says `owner`), and every session check
 *    requires one, so a ticket cannot sign anybody in;
 *  - verification requires `aud: "generation"`, which session tokens lack, so
 *    a session token is not a ticket.
 */
import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { JWT_ALGORITHM, JWT_SECRET } from "./index.js";

/** The seeded account AI-made shapes are credited to (migration 20261129000000_ai_user). */
export const AI_USER_ID = "00000000-0000-4000-8000-00000000a1a1";

/**
 * Upper bound on shapes in one generation. Each one adds its look to the
 * ticket, which rides on every `shape` message and must stay under the
 * socket's 2048-character cap (protocol.ts).
 */
export const MAX_GENERATION_SHAPES = 100;

const AUDIENCE = "generation";
// Long enough to cover a reconnect's resend; a shape sent later is credited to its sender.
const TICKET_TTL = "1h";
// base64url characters kept per look: 66 bits, far out of reach of a forgery within the ticket's hour
const LOOK_LENGTH = 11;
const POSITION = new Set(["x", "y", "centerX", "centerY", "points"]);

type TicketClaims = { gen: string; owner: string; roomId: string; looks: string };
type NewShape = { type: string; data: Record<string, unknown> };

export type Generation = { generationId: string; ids: string[]; ticket: string };

/**
 * A shape's look: a hash of its type and data with the position taken out.
 * The browser moves a drawing to a clear spot before sending it, so where a
 * shape is cannot be bound; everything else - text, size, colour, the shape
 * of an arrow - is.
 */
export function lookOf({ type, data }: NewShape): string {
  const look: Record<string, unknown> = { type };
  for (const [key, value] of Object.entries(data)) if (!POSITION.has(key)) look[key] = value;
  const points = data.points as { x: number; y: number }[] | undefined;
  if (Array.isArray(points) && points.length > 0) {
    const [first] = points;
    look.points = points.map((p) => [p.x - first!.x, p.y - first!.y]);
  }
  return createHash("sha256")
    .update(JSON.stringify(look, Object.keys(look).sort()))
    .digest("base64url")
    .slice(0, LOOK_LENGTH);
}

export function mintGeneration(input: { owner: string; roomId: string; shapes: NewShape[] }): Generation {
  const { owner, roomId, shapes } = input;
  if (shapes.length < 1 || shapes.length > MAX_GENERATION_SHAPES) {
    throw new Error(`A generation holds 1 to ${MAX_GENERATION_SHAPES} shapes, not ${shapes.length}`);
  }
  const gen = randomUUID();
  const claims: TicketClaims = { gen, owner, roomId, looks: shapes.map(lookOf).join("") };
  const ticket = jwt.sign(claims, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    audience: AUDIENCE,
    expiresIn: TICKET_TTL,
  });
  return { generationId: gen, ids: shapes.map((_, i) => `${gen}:${i}`), ticket };
}

/**
 * Whether `shape` is one this ticket was minted for, unchanged but for where
 * it is, sent by the person who asked for it, into the room it was asked for.
 */
export function isGeneratedBy(
  ticket: string,
  expected: { owner: string; roomId: string; shapeId: string; shape: NewShape }
): boolean {
  let claims: Partial<TicketClaims>;
  try {
    const decoded = jwt.verify(ticket, JWT_SECRET, { algorithms: [JWT_ALGORITHM], audience: AUDIENCE });
    if (typeof decoded === "string") return false;
    claims = decoded as Partial<TicketClaims>;
  } catch {
    return false;
  }
  const { gen, owner, roomId, looks } = claims;
  if (typeof gen !== "string" || typeof looks !== "string") return false;
  if (owner !== expected.owner || roomId !== expected.roomId) return false;

  const prefix = `${gen}:`;
  if (!expected.shapeId.startsWith(prefix)) return false;
  const index = expected.shapeId.slice(prefix.length);
  // digits only, so "01" or "1e0" cannot name the same slot twice
  if (!/^(0|[1-9]\d*)$/.test(index)) return false;
  const at = Number(index) * LOOK_LENGTH;
  return at < looks.length && looks.slice(at, at + LOOK_LENGTH) === lookOf(expected.shape);
}
