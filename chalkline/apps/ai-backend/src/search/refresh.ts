import { createLimiter } from "@repo/backend-common/resilience";
import { prismaClient } from "@repo/db-package/client";
import { CHUNKER, chunksOf } from "./chunks";

/** A board as search needs it: what `visibleRooms` gives. */
export type SearchRoom = { id: number; slug: string; autoTitle: boolean; searchPrint: string | null };
/** What the Shape table says about a board, freehand left out. A board with nothing on it has no counts. */
export type Counts = { n: number; created: Date | null; edited: Date | null; described: number };

/** The most boards, and the most shapes, one search reads again. */
export const REFRESH_ROOMS = 40;
export const REFRESH_SHAPES = 10_000;

/** The name search reads a board by: a stand-in ("Untitled board 7f3a") says nothing about it. */
export const nameOf = (room: { slug: string; autoTitle: boolean }) => (room.autoTitle ? "" : room.slug);

/**
 * A board's print: everything that changes when what search would read
 * changes. A new shape moves the count and the newest creation, an edit the
 * newest edit, a delete the count, a description arriving the described
 * count, a rename the name, a new reader the version.
 */
export const printOf = (name: string, counts?: Counts) =>
  JSON.stringify([CHUNKER, name, counts?.n ?? 0, counts?.created?.getTime() ?? null, counts?.edited?.getTime() ?? null, counts?.described ?? 0]);

/**
 * Which stale boards this search reads again: the most recently changed
 * first, within the two limits. The first always goes, however big, so a
 * huge board can't wait for ever; one that doesn't fit waits for the next search.
 */
export function planRefresh<T extends { id: number; n: number; changed: number }>(stale: T[]): { now: T[]; later: T[] } {
  const now: T[] = [];
  const later: T[] = [];
  let shapes = 0;
  for (const board of [...stale].sort((a, b) => b.changed - a.changed || b.id - a.id)) {
    if (now.length === 0 || (now.length < REFRESH_ROOMS && shapes + board.n <= REFRESH_SHAPES)) {
      now.push(board);
      shapes += board.n;
    } else later.push(board);
  }
  return { now, later };
}

// shortcut: counts every shape on every board the searcher can open, fine into the hundreds of thousands;
// past that have ws-backend stamp a changed-at time on the room
const countsOf = (ids: number[]) =>
  prismaClient.$queryRaw<(Counts & { id: number })[]>`
    SELECT s."roomId" AS id, count(*)::int AS n,
           max(s."createdAt") AS created, max(s."editedAt") AS edited,
           count(f."altText")::int AS described
    FROM "public"."Shape" s
    LEFT JOIN "public"."File" f ON s."type" = 'image' AND f."hash" = s."data"->>'hash'
    WHERE s."roomId" = ANY(${ids}::int[]) AND s."type" <> 'pencil'
    GROUP BY s."roomId"`;

/** Reads one board again: its pieces and its print change together, and a piece that didn't change keeps its row and its vectors. */
async function read(room: SearchRoom, print: string): Promise<string> {
  const shapes = await prismaClient.shape.findMany({ where: { roomId: room.id, type: { not: "pencil" } }, select: { id: true, type: true, data: true } });
  const hashes = new Set<string>();
  for (const { type, data } of shapes) {
    const hash = type === "image" && (data as { hash?: unknown } | null)?.hash;
    if (typeof hash === "string") hashes.add(hash);
  }
  const described = hashes.size ? await prismaClient.file.findMany({ where: { hash: { in: [...hashes] }, altText: { not: null } }, select: { hash: true, altText: true } }) : [];
  const pieces = chunksOf(shapes, new Map(described.map((file) => [file.hash, file.altText!])), nameOf(room));
  const keys = pieces.map((piece) => piece.key);
  await prismaClient.$transaction(async (tx) => {
    await tx.boardChunk.deleteMany({ where: { roomId: room.id, ...(keys.length && { key: { notIn: keys } }) } });
    if (pieces.length) await tx.boardChunk.createMany({ data: pieces.map((piece) => ({ roomId: room.id, ...piece })), skipDuplicates: true });
    await tx.room.update({ where: { id: room.id }, data: { searchPrint: print } });
  });
  return print;
}

// one read of a board at a time in this process; two servers are kept apart by the unique key on a piece
const reading = new Map<number, Promise<string>>();
// its own limit, not the database breaker's alone: a search may ask for 40 boards at once
const limiter = createLimiter("search-read", 4, 400);

/**
 * Brings the pieces of these boards up to date and returns the ids of the
 * boards left unread: over this search's limits, or failed. Search leaves
 * those out, as their pieces may hold words deleted since. A board is read
 * on its own, never many in one query, so no single query runs long.
 */
export async function refresh(rooms: SearchRoom[]): Promise<Set<number>> {
  if (!rooms.length) return new Set();
  const counts = new Map((await countsOf(rooms.map((room) => room.id))).map((row) => [row.id, row]));
  const stale = rooms.flatMap((room) => {
    const found = counts.get(room.id);
    // taken before the shapes are read: a shape drawn meanwhile makes the board stale again, never missed
    const print = printOf(nameOf(room), found);
    // never read and nothing on it: nothing to read
    if (print === room.searchPrint || (room.searchPrint === null && !found)) return [];
    return [{ id: room.id, room, print, n: found?.n ?? 0, changed: Math.max(found?.created?.getTime() ?? 0, found?.edited?.getTime() ?? 0) }];
  });
  const { now, later } = planRefresh(stale);
  const unread = new Set(later.map((board) => board.id));
  await Promise.all(
    now.map(async ({ room, print }) => {
      try {
        let pending = reading.get(room.id);
        if (!pending) {
          pending = limiter.run(() => read(room, print)).finally(() => reading.delete(room.id));
          reading.set(room.id, pending);
        }
        // a read another search began may have looked before this board last changed
        if ((await pending) !== print) unread.add(room.id);
      } catch (err) {
        console.error(`[search] could not read board ${room.id} again`, err);
        unread.add(room.id);
      }
    }),
  );
  return unread;
}
