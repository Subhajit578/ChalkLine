/**
 * Generation tickets: how the WebSocket server knows a shape came from an AI
 * generation without believing the client.
 *
 * The HTTP server mints the generation - its id, the ids of every shape in it,
 * and a ticket signed with the secret both servers share. The client sends
 * each shape with the ticket, and the socket server credits the shape to
 * ChalkLine AI only when the ticket checks out. No database lookup.
 *
 * Signed with JWT_SECRET, the same key as session tokens, so the two must never
 * be mistaken for each other:
 *  - a ticket has no `userId` claim (it says `owner`), and every session check
 *    requires one, so a ticket cannot sign anybody in;
 *  - verification requires `aud: "generation"`, which session tokens lack, so
 *    a session token is not a ticket.
 */
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { JWT_ALGORITHM, JWT_SECRET } from "./index.js";

/** The seeded account AI-made shapes are credited to (migration 20261129000000_ai_user). */
export const AI_USER_ID = "00000000-0000-4000-8000-00000000a1a1";

/** Upper bound on shapes in one generation; also keeps the ticket small. */
export const MAX_GENERATION_SHAPES = 500;

const AUDIENCE = "generation";
// Long enough to cover a reconnect's resend; a shape sent later is credited to its sender.
const TICKET_TTL = "1h";

type TicketClaims = { gen: string; owner: string; roomId: string; count: number };

export type Generation = { generationId: string; ids: string[]; ticket: string };

export function mintGeneration(input: { owner: string; roomId: string; count: number }): Generation {
  const { owner, roomId, count } = input;
  if (!Number.isInteger(count) || count < 1 || count > MAX_GENERATION_SHAPES) {
    throw new Error(`A generation holds 1 to ${MAX_GENERATION_SHAPES} shapes, not ${count}`);
  }
  const gen = randomUUID();
  const claims: TicketClaims = { gen, owner, roomId, count };
  const ticket = jwt.sign(claims, JWT_SECRET, {
    algorithm: JWT_ALGORITHM,
    audience: AUDIENCE,
    expiresIn: TICKET_TTL,
  });
  return { generationId: gen, ids: Array.from({ length: count }, (_, i) => `${gen}:${i}`), ticket };
}

/**
 * Whether `shapeId` is one of the shapes this ticket was minted for, sent by
 * the person who asked for it, into the room it was asked for.
 *
 * shortcut: covers ids, not geometry - a requester could alter a generated
 * shape before sending it and it would still be credited to the AI. Harmless
 * for a contributors list; hash the shape data into the ticket if attribution
 * ever feeds billing or moderation.
 */
export function isGeneratedBy(
  ticket: string,
  expected: { owner: string; roomId: string; shapeId: string }
): boolean {
  let claims: Partial<TicketClaims>;
  try {
    const decoded = jwt.verify(ticket, JWT_SECRET, { algorithms: [JWT_ALGORITHM], audience: AUDIENCE });
    if (typeof decoded === "string") return false;
    claims = decoded as Partial<TicketClaims>;
  } catch {
    return false;
  }
  const { gen, owner, roomId, count } = claims;
  if (typeof gen !== "string" || typeof count !== "number") return false;
  if (owner !== expected.owner || roomId !== expected.roomId) return false;

  const prefix = `${gen}:`;
  if (!expected.shapeId.startsWith(prefix)) return false;
  const index = expected.shapeId.slice(prefix.length);
  // digits only, so "01" or "1e0" cannot name the same slot twice
  return /^(0|[1-9]\d*)$/.test(index) && Number(index) < count;
}
