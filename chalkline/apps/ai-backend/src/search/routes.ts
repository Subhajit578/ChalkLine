import { Router, type RequestHandler } from "express";
import { prismaClient } from "@repo/db-package/client";
import { SearchSchema } from "@repo/common/types";
import { isLoggedIn } from "@repo/backend-common/auth";
import { firstIssue, run } from "../routes";
import { visibleRooms } from "@repo/db-package/rooms";
import { nameOf, refresh, type SearchRoom } from "./refresh";
import { byMeaning } from "./meaning";
import { fuse, likePatterns, rankWords, resultSnippet, termsOf, type Hit } from "./match";

/** Pieces the database hands over for our code to judge, and the most shapes a result names. */
const MAX_CANDIDATES = 500;
const MAX_RESULT_SHAPES = 40;

type Listed = SearchRoom & { shareId: string; owned: boolean; owner?: string };

/** Pieces of these boards where every term begins a word, best first: the database narrows, `rankWords` decides. */
async function wordHits(roomIds: number[], terms: string[]): Promise<Hit[]> {
  // shortcut: when more than 500 pieces hold the letters somewhere, older pieces aren't looked at; a trigram index is the upgrade
  const rows = await prismaClient.$queryRaw<Hit[]>`
    SELECT c."id", c."roomId", c."shapeIds", c."text"
    FROM "public"."BoardChunk" c
    WHERE c."roomId" = ANY(${roomIds}::int[]) AND c."folded" LIKE ALL(${likePatterns(terms)}::text[])
    ORDER BY c."id" DESC
    LIMIT ${MAX_CANDIDATES}`;
  return rankWords(rows, terms);
}

/**
 * Search inside every board the caller can open. The boards come from
 * `visibleRooms` and nowhere else: a request can't name one. What was
 * searched for is never logged.
 */
export function searchRoutes(limiter: RequestHandler): Router {
  const router = Router();

  router.post("/search", isLoggedIn, limiter, async (req, res) => {
    const parsed = SearchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const userId = req.userId!;
    const { q } = parsed.data;
    const terms = termsOf(q);
    await run(res, "search your boards", async (signal) => {
      const { owned, joined } = await visibleRooms(userId);
      const rooms = new Map<number, Listed>();
      for (const { admin, ...room } of joined) rooms.set(room.id, { ...room, owned: false, owner: admin.username });
      for (const room of owned) rooms.set(room.id, { ...room, owned: true });
      // a board left unread may hold words deleted since, so it sits this search out
      const unread = await refresh([...rooms.values()]);
      const readable = [...rooms.keys()].filter((id) => !unread.has(id));
      if (signal.aborted) return;
      const titles = new Map(readable.map((id) => [id, nameOf(rooms.get(id)!)]));
      // side by side, so the word query isn't queued behind a provider
      const [words, meaning] = await Promise.all([
        terms.length && readable.length ? wordHits(readable, terms) : [],
        byMeaning(userId, q, readable, titles, signal),
      ]);
      const results = fuse(words, meaning.hits).map((found) => {
        const { best, by, more } = found;
        const { slug, shareId, owned, owner } = rooms.get(best.roomId)!;
        return {
          roomId: best.roomId,
          slug,
          shareId,
          owned,
          ...(owner !== undefined && { owner }),
          snippet: resultSnippet(found, terms),
          shapeIds: best.shapeIds.slice(0, MAX_RESULT_SHAPES),
          by,
          more,
        };
      });
      return res.send({ results, meaning: { state: meaning.state, ...(meaning.message && { message: meaning.message }) }, unread: unread.size });
    });
  });

  return router;
}
