import { Router, type RequestHandler } from "express";
import { isLoggedIn } from "@repo/backend-common/auth";
import { createLimiter } from "@repo/backend-common/resilience";
import { prismaClient } from "@repo/db-package/client";
import { MAX_IMAGE_BYTES, type BoardDigest } from "@repo/common/types";
import { canSee, markKeyUsed, resolveModel } from "./keys";
import { FREE_KEY_ID } from "./house";
import { createLLM, type LLM } from "./llm";
import { DESCRIBE_SYSTEM, DESCRIPTION_WORDS } from "./prompts";
import type { Provider } from "./providers";
import type { GenerateRequest, Generation } from "./types";

/** Characters a description keeps. */
export const DESCRIPTION_CHARS = 300;

const QUOTES: Record<string, string> = { '"': '"', "“": "”", "'": "'", "‘": "’" };

/** The model's answer as a description: one line, without the quotes a model likes to wrap it in, cut at a word. */
export function cleanDescription(text: string): string {
  let line = text.replace(/\s+/g, " ").trim();
  for (;;) {
    const close = QUOTES[line[0] ?? ""];
    if (!close || line.length < 2 || !line.endsWith(close) || line.slice(1, -1).includes(close)) break;
    line = line.slice(1, -1).trim();
  }
  const chars = Array.from(line);
  if (chars.length <= DESCRIPTION_CHARS) return line;
  const cut = chars.slice(0, DESCRIPTION_CHARS - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > DESCRIPTION_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** Gemini reads no GIFs; every provider reads the PNG and WebP the browser uploads. */
export const canDescribe = (provider: Provider, mimeType: string) => !(provider === "gemini" && mimeType === "image/gif");

export function describeRequest(mimeType: string, bytes: Buffer, signal?: AbortSignal): GenerateRequest {
  return { system: DESCRIBE_SYSTEM, prompt: "Describe this image.", images: [{ mediaType: mimeType, base64: bytes.toString("base64") }], maxTokens: 300, signal, keepCutOff: true };
}

// a sentence ends at . ! ? or … (and any closing quote or bracket) before a space or the end
const SENTENCE_END = /[.!?…]["”’')\]]*$/;
const count = (text: string, char: string) => text.split(char).length - 1;

/** A description the token limit cut off: its whole sentences, the first and then as many as fit DESCRIPTION_WORDS; "" when none is whole. */
export function wholeSentences(text: string): string {
  const kept: string[] = [];
  let sentence = "";
  let words = 0;
  for (const piece of text.trim().split(/(?<=[.!?…]["”’')\]]*)\s+/)) {
    sentence = sentence ? `${sentence} ${piece}` : piece;
    // an end inside a quote ("Open a board. Send the link.") isn't the sentence's
    if (!SENTENCE_END.test(sentence) || count(sentence, '"') % 2 || count(sentence, "“") !== count(sentence, "”")) continue;
    words += sentence.split(/\s+/).length;
    if (kept.length && words > DESCRIPTION_WORDS) break;
    kept.push(sentence);
    sentence = "";
  }
  return kept.join(" ");
}

/** What is stored for a model's answer: describing is the one request whose cut-off answer is still used, as its whole sentences. */
export function descriptionOf(answer: Generation): string {
  return cleanDescription(answer.truncated ? wholeSentences(answer.text) : answer.text);
}

/**
 * Describes one stored image and keeps the description, unless it has one
 * already: the first description wins, so two describing at once can't
 * replace each other's. The description kept, or null.
 */
export async function describeImage(hash: string, llm: LLM, provider: Provider, signal?: AbortSignal): Promise<string | null> {
  const file = await prismaClient.file.findUnique({ where: { hash }, select: { mimeType: true, altText: true } });
  if (!file || file.altText) return file?.altText ?? null;
  if (!canDescribe(provider, file.mimeType)) return null;
  // loaded on first use: storage checks its settings as it loads, and unit tests that load the routes set none
  const { getObjectBytes } = require("@repo/backend-common/storage") as typeof import("@repo/backend-common/storage");
  const bytes = await getObjectBytes(hash, MAX_IMAGE_BYTES);
  if (!bytes || bytes.length > MAX_IMAGE_BYTES) return null;
  const description = descriptionOf(await llm.generate(describeRequest(file.mimeType, bytes, signal)));
  if (!description) return null;
  const { count } = await prismaClient.file.updateMany({ where: { hash, altText: null }, data: { altText: description } });
  if (count === 1) return description;
  return (await prismaClient.file.findUnique({ where: { hash }, select: { altText: true } }))?.altText ?? null;
}

// one describing of an image at a time: whoever else wants it waits for that one
const inFlight = new Map<string, Promise<string | null>>();
function once(hash: string, describe: () => Promise<string | null>): Promise<string | null> {
  const running = inFlight.get(hash);
  if (running) return running;
  const started = describe().finally(() => inFlight.delete(hash));
  inFlight.set(hash, started);
  return started;
}

// background work for the whole process: a few at a time, a bounded queue, and past that dropped
const background = createLimiter("describe", 3, 100);

/** Describes an image in the background with the user's default key, if they have one that can see. Never throws. */
export function queueDescribe(hash: string, userId: string): void {
  once(hash, () =>
    background.run(async () => {
      const target = await resolveModel(userId).catch(() => null);
      // free AI keeps its few picture requests for what someone asks for, not background describing
      if (!target || target.keyId === FREE_KEY_ID || !canSee(target.provider, target.model)) return null;
      const description = await describeImage(hash, createLLM(target), target.provider);
      await markKeyUsed(target.keyId);
      return description;
    }),
  ).catch((err) => console.warn(`[ai] could not describe ${hash.slice(0, 12)}:`, err instanceof Error ? err.message : "unknown error"));
}

/** How many undescribed images reading a board describes first, and how long it waits for them. */
export const READ_DESCRIBE = 6;
export const READ_WAIT_MS = 15_000;

/**
 * What's in the images on a board, by hash, for boardText: the descriptions
 * stored, and up to READ_DESCRIBE more written now with the reader's key,
 * waiting at most READ_WAIT_MS (one still going is kept when it ends, for
 * next time). Never throws: a board reads without them.
 */
export async function boardDescriptions(board: BoardDigest, userId: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const hashes = [...new Set(board.nodes.flatMap((n) => (n.hash ? [n.hash] : [])))];
  if (!hashes.length) return found;
  try {
    const rows = await prismaClient.file.findMany({ where: { hash: { in: hashes } }, select: { hash: true, altText: true } });
    const stored = new Map(rows.map((r) => [r.hash, r.altText]));
    for (const [hash, text] of stored) if (text) found.set(hash, text);
    // in board order, what the question is about first, as the digest lists them
    const missing = hashes.filter((h) => stored.has(h) && !stored.get(h)).slice(0, READ_DESCRIBE);
    if (!missing.length) return found;
    const target = await resolveModel(userId);
    if (target.keyId === FREE_KEY_ID || !canSee(target.provider, target.model)) return found;
    const llm = createLLM(target);
    const work = Promise.allSettled(
      missing.map((hash) => once(hash, () => describeImage(hash, llm, target.provider)).then((text) => void (text && found.set(hash, text)))),
    );
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, READ_WAIT_MS)))]);
    clearTimeout(timer);
    void work.then(() => markKeyUsed(target.keyId));
    return new Map(found);
  } catch (err) {
    console.warn("[ai] could not read a board's images:", err instanceof Error ? err.message : "unknown error");
    return new Map(found);
  }
}

/**
 * The API's upload routes call this, passing on the uploader's own token, so a new picture
 * is described with the uploader's key. Answers at once; the describing happens in the background.
 */
export function describeRoutes(limiter: RequestHandler): Router {
  const router = Router();
  router.post("/ai/describe", isLoggedIn, limiter, async (req, res) => {
    const hash = typeof req.body?.hash === "string" ? req.body.hash : "";
    if (!/^[a-f0-9]{64}$/.test(hash)) return res.status(422).send({ message: "That is not an image" });
    const file = await prismaClient.file.findUnique({ where: { hash }, select: { altText: true } });
    if (!file) return res.status(404).send({ message: "No such image" });
    if (file.altText === null) queueDescribe(hash, req.userId!);
    return res.status(202).send({ queued: file.altText === null });
  });
  return router;
}
