import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLimiter } from "@repo/backend-common/resilience";
import { prismaClient } from "@repo/db-package/client";
import { markKeyUsed, resolveEmbedKey } from "../ai/keys";
import { createLLM } from "../ai/llm";
import { EMBED_DIMS, PROVIDER_NAMES, ProviderError } from "../ai/providers";
import type { Hit } from "./match";

/** Pieces one search will send to be embedded, how many to a request, and how long the search waits for them. */
export const EMBED_PER_SEARCH = 1000;
export const EMBED_BATCH = 100;
// shortcut: sized for Gemini's free tier, which takes 100 texts a minute, the question among them (a batch of 100 is always refused there); a paid key could take 100 a request
const SMALLER_BATCH: Record<string, number> = { gemini: 30 };
export const EMBED_WAIT_MS = 10_000;
/** Pieces the database hands back as the nearest. */
const NEAREST = 30;

/**
 * Under this likeness a piece is no match: the nearest piece to nonsense is
 * still the nearest. One per model, as they score very differently.
 */
export const FLOORS: Record<string, number> = {
  "mock:mock-embed": 0.25,
  // set from 10 real searches on 2026-12-13: every intended match scored 0.388 or more, every wrong piece 0.330 or less
  "openai:text-embedding-3-small": 0.35,
  // set from 35 real searches on 2026-12-14: every intended match scored 0.669 or more, every unrelated question 0.623 or less. Typed nonsense reaches 0.682 against boards of single short words, which no floor separates
  "gemini:gemini-embedding-2": 0.66,
};

/** Development only: the last search by meaning, with the nearest pieces and their scores, for setting the floors. */
export const LAST_SEARCH = join(tmpdir(), "chalkline-last-search.json");

export type Meaning = { hits: Hit[]; state: "on" | "off" | "failed"; message?: string };
type Scored = Hit & { similarity: number };

/** A vector as pgvector reads it. It goes into SQL, so anything but the right count of finite numbers is refused. */
export function vectorLiteral(vector: number[]): string {
  if (!Array.isArray(vector) || vector.length !== EMBED_DIMS || !vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
    throw new Error("not a vector");
  }
  return `[${vector.join(",")}]`;
}

/** The pieces alike enough to count, for the model that scored them; a model with no floor matches nothing. */
export const overFloor = <T extends { similarity: number }>(rows: T[], model: string) => rows.filter((row) => row.similarity >= (FLOORS[model] ?? Infinity));

// every embedding call in this process: a first search of many boards is ten requests on its own
const limiter = createLimiter("embed", 6, 60);
// pieces being embedded now, so a second search waits for them instead of paying for them again
const embedding = new Map<string, Promise<void>>();

/**
 * Embeds the pieces of these boards that have no vector for this model yet,
 * newest first, and stores each batch as it lands. Resolves once every
 * batch has ended, well or badly: a batch that fails leaves its pieces for
 * the next search.
 */
async function embedMissing(llm: ReturnType<typeof createLLM>, model: string, roomIds: number[], titles: ReadonlyMap<number, string>): Promise<void> {
  const missing = await prismaClient.$queryRaw<{ id: number; roomId: number; text: string }[]>`
    SELECT c."id", c."roomId", c."text"
    FROM "public"."BoardChunk" c
    WHERE c."roomId" = ANY(${roomIds}::int[])
      AND NOT EXISTS (SELECT 1 FROM "public"."ChunkVector" v WHERE v."chunkId" = c."id" AND v."model" = ${model})
    ORDER BY c."id" DESC
    LIMIT ${EMBED_PER_SEARCH}`;
  const waits = new Set<Promise<void>>();
  const mine = missing.filter((piece) => {
    const under = embedding.get(`${model}:${piece.id}`);
    if (under) waits.add(under);
    return !under;
  });
  const size = SMALLER_BATCH[model.split(":")[0]!] ?? EMBED_BATCH;
  for (let from = 0; from < mine.length; from += size) {
    const batch = mine.slice(from, from + size);
    // no signal: a browser that leaves has still paid for these, and the next search wants them
    const work = limiter
      .run(async () => {
        const vectors = await llm.embed({ inputs: batch.map((piece) => ({ title: titles.get(piece.roomId) || undefined, text: piece.text })), kind: "document" });
        // the join drops a piece replaced meanwhile; of two people embedding one piece at once, the first vector stays
        await prismaClient.$executeRaw`
          INSERT INTO "public"."ChunkVector" ("chunkId", "model", "embedding")
          SELECT v.id, ${model}, v.embedding::vector
          FROM unnest(${batch.map((piece) => piece.id)}::int[], ${vectors.map(vectorLiteral)}::text[]) AS v(id, embedding)
          JOIN "public"."BoardChunk" c ON c."id" = v.id
          ON CONFLICT DO NOTHING`;
      })
      .catch((err) => console.error("[search] could not embed a batch of pieces:", err instanceof Error ? err.message : "unknown error"))
      .finally(() => batch.forEach((piece) => embedding.delete(`${model}:${piece.id}`)));
    batch.forEach((piece) => embedding.set(`${model}:${piece.id}`, work));
    waits.add(work);
  }
  await Promise.all(waits);
}

/**
 * The pieces of these boards nearest in meaning to what was searched, best
 * first (of two just as near, the newer), on the searcher's own key. Never throws: with no key that embeds
 * it's "off", and anything that goes wrong is "failed" with a sentence, so
 * word matches still answer.
 */
export async function byMeaning(userId: string, q: string, roomIds: number[], titles: ReadonlyMap<number, string>, signal: AbortSignal): Promise<Meaning> {
  try {
    const key = await resolveEmbedKey(userId);
    if (!key) return { hits: [], state: "off" };
    if (!roomIds.length) return { hits: [], state: "on" };
    const llm = createLLM(key);
    const model = `${key.provider}:${key.model}`;
    // the question first, so it isn't queued behind this search's own batches
    const giveUp = new AbortController();
    const asked = limiter.run(() => llm.embed({ inputs: [{ text: q }], kind: "query", signal: AbortSignal.any([signal, giveUp.signal]) }));
    asked.catch(() => {});
    const filled = embedMissing(llm, model, roomIds, titles).catch((err) => console.error("[search] could not look for pieces to embed:", err instanceof Error ? err.message : "unknown error"));
    // if the question is refused there's nothing to wait for: the pieces carry on being embedded for next time
    const ready = Promise.all([asked, filled]);
    ready.catch(() => {});
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), EMBED_WAIT_MS)));
    let question: number[][] | null;
    try {
      // batches still going when the wait ends store their vectors when they land, for the next search
      await Promise.race([ready, late]);
      question = await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
    if (!question) {
      giveUp.abort();
      return { hits: [], state: "failed", message: `${PROVIDER_NAMES[key.provider]} took too long to answer - try again` };
    }
    void markKeyUsed(key.keyId);
    const literal = vectorLiteral(question[0]!);
    const nearest = await prismaClient.$queryRaw<Scored[]>`
      SELECT c."id", c."roomId", c."shapeIds", c."text",
             1 - (v."embedding" <=> ${literal}::vector) AS similarity
      FROM "public"."ChunkVector" v
      JOIN "public"."BoardChunk" c ON c."id" = v."chunkId"
      WHERE v."model" = ${model} AND c."roomId" = ANY(${roomIds}::int[])
      ORDER BY v."embedding" <=> ${literal}::vector, c."id" DESC
      LIMIT ${NEAREST}`;
    if (process.env.NODE_ENV === "development") {
      const shown = nearest.slice(0, 20).map(({ id, roomId, similarity, text }) => ({ id, roomId, similarity, text: text.slice(0, 80) }));
      writeFileSync(LAST_SEARCH, JSON.stringify({ question: q, model, floor: FLOORS[model], nearest: shown }, null, 2));
    }
    return { hits: overFloor(nearest, model).map(({ similarity, ...hit }) => hit), state: "on" };
  } catch (err) {
    if (err instanceof ProviderError) return { hits: [], state: "failed", message: err.message };
    // the limiter turning a call away, or the database: neither is the searcher's to fix
    console.error("[search] search by meaning failed:", err instanceof Error ? err.message : "unknown error");
    return { hits: [], state: "failed", message: "ChalkLine is busy - search by meaning will be back shortly" };
  }
}
