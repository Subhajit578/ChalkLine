import { Router, type RequestHandler, type Response } from "express";
import type { z } from "zod";
import { prismaClient } from "@repo/db-package/client";
import { mintGeneration } from "@repo/backend-common/generation";
import { AiAnnotateSchema, AiBrainstormSchema, AiDrawSchema, AiHandwritingSchema, AiPickSchema, AiTidySchema, AiTitleSchema, AiWordsSchema, type BoardDigest } from "@repo/common/types";
import { isLoggedIn } from "@repo/backend-common/auth";
import { canSee, markKeyUsed, resolveModel } from "./keys";
import { validateToolCalls } from "./llm";
import { freeAllowance, llmFor } from "./house";
import { ProviderError } from "./providers";
import { allConnected, annotateShapes, DRAW_TOOLS, NOTE_TOOLS, toShapes, type NewShape } from "./drawTools";
import { ANNOTATE_TOOLS, annotatePrompt, MAX_PARTS, MAX_UNNAMED_PARTS, toParts } from "./annotateTool";
import { HANDWRITING_TOOLS, handwritingPrompt, readNotes, toTexts } from "./handwriting";
import { readDimensions, sniffImageType } from "@repo/backend-common/imageSize";
import { TIDY_TOOLS } from "./tidyTools";
import { ANNOTATE_SYSTEM, BRAINSTORM_SYSTEM, DRAW_SYSTEM, HANDWRITING_SYSTEM, PICK_SYSTEM, SPELLING_SYSTEM, TIDY_SYSTEM, TITLE_SYSTEM, TRANSLATE_SYSTEM, brainstormPrompt, pickPrompt, tidyPrompt } from "./prompts";
import { pickOf } from "./pick";
import { filterChanges, runBatches, WORD_TOOLS, WORDS_DEADLINE_MS, wordsPrompt } from "./wordTools";
import { cleanTitle, nextFree, TITLE_TOOLS, TITLE_TRIES } from "./titleTool";
import { boardText, withoutRefs } from "./boardText";
import { boardDescriptions } from "./describe";
import type { Generation, GenerateRequest, ImageInput, Tool } from "./types";

const MOCK_PAUSE_MS = 1500;
const MODEL_SAID_MAX = 300;

export const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "Check what you sent and try again";

export async function isOnBoard(userId: string, roomId: string) {
  const room = await prismaClient.room.findUnique({
    where: { id: Number(roomId) },
    select: { adminId: true, members: { where: { userId }, select: { id: true } } },
  });
  return room !== null && (room.adminId === userId || room.members.length > 0);
}

/** One request on the user's default key and model, or on `target` when the request had to know it first. */
export async function ask(userId: string, request: GenerateRequest, target?: Awaited<ReturnType<typeof resolveModel>>) {
  target ??= await resolveModel(userId);
  // the mock answers at once; a pause lets the "asking ChalkLine AI" badge show in development
  if (target.provider === "mock") await new Promise((resolve) => setTimeout(resolve, MOCK_PAUSE_MS));
  request.signal?.throwIfAborted();
  const answer = await llmFor(target).generate(request);
  await markKeyUsed(target.keyId);
  return answer;
}

/** ask(), with the answer handed to onText as it is written. No pause for the mock: it streams slowly enough. */
export async function askStream(userId: string, request: GenerateRequest, onText: (text: string) => void) {
  const target = await resolveModel(userId);
  const answer = await llmFor(target).stream(request, onText);
  await markKeyUsed(target.keyId);
  return answer;
}

/** When the model did nothing usable: its own sentence if it wrote one, else the fallback. */
export function nothingDone(said: string, fallback: string) {
  const sentence = said.trim();
  if (!sentence) return fallback;
  // cut by code point, so an emoji at the cut is not split in half
  const chars = Array.from(sentence);
  return `The model said: “${chars.length > MODEL_SAID_MAX ? `${chars.slice(0, MODEL_SAID_MAX).join("")}…` : sentence}”`;
}

/** Runs an AI request, abandoning the provider call if the browser stops waiting for it. */
export async function run(res: Response, failure: string, work: (signal: AbortSignal) => Promise<unknown>) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  try {
    await work(controller.signal);
  } catch (err) {
    if (controller.signal.aborted) return;
    if (err instanceof ProviderError) return res.status(err.status).send({ message: err.message });
    console.error(`[ai] ${failure} failed:`, err instanceof Error ? err.message : "unknown error");
    return res.status(500).send({ message: `Could not ${failure}` });
  }
}

/** A drawing's answer: its shapes with their ids and the ticket that credits them to the AI, or a 422 with the model's own words. */
function sendDrawing(res: Response, owner: string, roomId: string, answer: Generation, tools: Tool[], fallback: string, board?: BoardDigest) {
  const { valid, rejected } = validateToolCalls(tools, answer.toolCalls);
  // words written from a board name its boxes by their words, whatever the model wrote
  const { shapes, dropped, diagram } = toShapes(board ? valid.map((call) => ({ ...call, args: withoutRefs(board, call.args) })) : valid);
  if (shapes.length === 0) return res.status(422).send({ message: nothingDone(answer.text, fallback) });
  return sendShapes(res, owner, roomId, shapes, { rejected: rejected + dropped, ...(diagram && { diagram }), usage: answer.usage });
}

/** Shapes made for someone, with the generation id and ticket that let them land as ChalkLine AI's. */
export function sendShapes(res: Response, owner: string, roomId: string, shapes: NewShape[], extra: object) {
  const { generationId, ids, ticket } = mintGeneration({ owner, roomId, shapes });
  return res.send({ generationId, ticket, shapes: shapes.map((shape, i) => ({ id: ids[i]!, ...shape })), rejected: 0, ...extra });
}

/** The size Claude reads an image at without resizing it: its long edge, and its 28-pixel tiles. */
const VISION_EDGE = 1568;
const VISION_TILES = 1568;

/** A picture the browser sent for a model to look at: its type and size, or why it can't be used (`to`: what it was for). */
function pictureOf(base64: string, to: string): { mediaType: string; size: { width: number; height: number } } | { refused: string } {
  const bytes = Buffer.from(base64, "base64");
  const mediaType = sniffImageType(bytes);
  const size = readDimensions(bytes);
  if (!mediaType || !size) return { refused: "That isn't an image ChalkLine can read" };
  const tooLarge = Math.max(size.width, size.height) > VISION_EDGE || Math.ceil(size.width / 28) * Math.ceil(size.height / 28) > VISION_TILES;
  return tooLarge ? { refused: `That copy of the image is too large to ${to}` } : { mediaType, size };
}

/** The caller's default model, when it can be shown an image. */
async function seeingModel(userId: string) {
  const target = await resolveModel(userId);
  if (!canSee(target.provider, target.model)) throw new ProviderError("That model can't see images - choose another in AI keys", 400);
  return target;
}

export function aiRoutes(limits: RequestHandler[]): Router {
  const router = Router();

  // what a message typed into the chat asks for, read from its words alone: this model never sees the board
  router.post("/ai/pick", isLoggedIn, ...limits, freeAllowance(false), async (req, res) => {
    const parsed = AiPickSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { text, canTidy } = parsed.data;
    await run(res, "read that message", async (signal) => {
      const answer = await ask(req.userId!, { system: PICK_SYSTEM, prompt: pickPrompt(text, canTidy), maxTokens: 20, keepCutOff: true, signal });
      return res.send({ pick: pickOf(answer.text, canTidy), usage: answer.usage });
    });
  });

  router.post("/ai/draw", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiDrawSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt } = parsed.data;
    const userId = req.userId!;
    await run(res, "draw that", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      // the prompt's 30 shapes and 30 arrows are about 8,300 tokens on Claude (175 an add_rect, 100 a connect); a cap costs only what's used
      const answer = await ask(userId, { system: DRAW_SYSTEM, prompt, tools: DRAW_TOOLS, maxTokens: 12_000, signal, finished: allConnected });
      return sendDrawing(res, userId, roomId, answer, DRAW_TOOLS, "The model didn't draw anything - try a different model in AI keys");
    });
  });

  // the one Draw-tab request that reads the board; its model can only put up notes
  router.post("/ai/brainstorm", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiBrainstormSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt, board } = parsed.data;
    const userId = req.userId!;
    await run(res, "brainstorm that", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const pictures = await boardDescriptions(board, userId);
      const request = { system: BRAINSTORM_SYSTEM, prompt: brainstormPrompt(boardText(board, pictures), prompt), tools: NOTE_TOOLS, maxTokens: 4096, signal, finished: () => true };
      const answer = await ask(userId, request);
      return sendDrawing(res, userId, roomId, answer, NOTE_TOOLS, "The model didn't write any notes - try a different model in AI keys", board);
    });
  });

  // labels for an image's parts, beside it; the browser sends a copy small enough that boxes come back in its pixels
  router.post("/ai/annotate", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiAnnotateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt, image, box, taken } = parsed.data;
    const userId = req.userId!;
    const picture = pictureOf(image, "annotate");
    if ("refused" in picture) return res.status(400).send({ message: picture.refused });
    const { mediaType, size } = picture;
    await run(res, "annotate that image", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const target = await seeingModel(userId);
      const request = {
        system: ANNOTATE_SYSTEM,
        prompt: annotatePrompt(target.provider, size, prompt),
        images: [{ mediaType, base64: image, detail: "high" as const }],
        tools: ANNOTATE_TOOLS,
        maxTokens: 1500,
        signal,
        finished: () => true,
      };
      const answer = await ask(userId, request, target);
      const parts = toParts(validateToolCalls(ANNOTATE_TOOLS, answer.toolCalls).valid, target.provider, size, prompt ? MAX_PARTS : MAX_UNNAMED_PARTS);
      const shapes = annotateShapes(box, parts, taken);
      if (!shapes.length) return res.status(422).send({ message: nothingDone(answer.text, "The model didn't label anything - try a different model in AI keys") });
      return sendShapes(res, userId, roomId, shapes, { diagram: "annotations", anchored: true, usage: answer.usage });
    });
  });

  // handwriting typed out: each note arrives as a picture of its strokes alone, and the model can only answer with words
  router.post("/ai/handwriting", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiHandwritingSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, notes } = parsed.data;
    const userId = req.userId!;
    const images: ImageInput[] = [];
    for (const note of notes) {
      const picture = pictureOf(note.image, "read");
      if ("refused" in picture) return res.status(400).send({ message: picture.refused });
      images.push({ mediaType: picture.mediaType, base64: note.image, detail: "high" });
    }
    await run(res, "read that handwriting", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const target = await seeingModel(userId);
      const request = { system: HANDWRITING_SYSTEM, prompt: handwritingPrompt(notes.length), images, tools: HANDWRITING_TOOLS, maxTokens: 4096, signal, finished: () => true };
      const answer = await ask(userId, request, target);
      const { shapes, read } = toTexts(notes, readNotes(validateToolCalls(HANDWRITING_TOOLS, answer.toolCalls).valid, notes.length));
      if (!shapes.length) return res.status(422).send({ message: nothingDone(answer.text, "The model found no words in that handwriting") });
      return sendShapes(res, userId, roomId, shapes, { diagram: "handwriting", read, usage: answer.usage });
    });
  });

  router.post("/ai/tidy", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiTidySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt, boxes } = parsed.data;
    const userId = req.userId!;
    await run(res, "tidy those shapes", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const request = { system: TIDY_SYSTEM, prompt: tidyPrompt(prompt, boxes), tools: TIDY_TOOLS, maxTokens: 1024, signal };
      const answer = await ask(userId, request);
      const { valid, rejected } = validateToolCalls(TIDY_TOOLS, answer.toolCalls);
      if (valid.length === 0) {
        return res.status(422).send({ message: nothingDone(answer.text, "The model didn't suggest a change - try other words, or another model in AI keys") });
      }
      return res.send({ ops: valid, rejected, usage: answer.usage });
    });
  });

  router.post("/ai/words", isLoggedIn, ...limits, freeAllowance(), async (req, res) => {
    const parsed = AiWordsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, mode, language, items } = parsed.data;
    const userId = req.userId!;
    await run(res, mode === "spelling" ? "check the spelling" : "translate that", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const system = mode === "spelling" ? SPELLING_SYSTEM : TRANSLATE_SYSTEM;
      const result = await runBatches(
        items,
        async (batch) => {
          const answer = await ask(userId, { system, prompt: wordsPrompt(batch, language), tools: WORD_TOOLS, maxTokens: 8192, signal });
          return { changes: filterChanges(batch, validateToolCalls(WORD_TOOLS, answer.toolCalls).valid), usage: answer.usage };
        },
        Date.now() + WORDS_DEADLINE_MS,
        () => signal.aborted
      );
      // nothing to change is an answer too, not a failure
      return res.send(result);
    });
  });

  router.post("/ai/title", isLoggedIn, ...limits, freeAllowance(false), async (req, res) => {
    const parsed = AiTitleSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, board } = parsed.data;
    const userId = req.userId!;
    const id = Number(roomId);
    await run(res, "name this board", async (signal) => {
      const room = await prismaClient.room.findUnique({ where: { id }, select: { adminId: true, slug: true, autoTitle: true } });
      if (!room) return res.status(404).send({ message: "Invalid Room Id" });
      if (room.adminId !== userId) return res.status(403).send({ message: "Only the board's owner can have it named" });
      if (!room.autoTitle) return res.status(409).send({ message: "This board already has a name" });
      const pictures = await boardDescriptions(board, userId);
      const request = { system: TITLE_SYSTEM, prompt: `${boardText(board, pictures)}\n\nName this board.`, tools: TITLE_TOOLS, maxTokens: 200, signal, finished: () => true };
      const answer = await ask(userId, request);
      const call = validateToolCalls(TITLE_TOOLS, answer.toolCalls).valid[0];
      const title = cleanTitle(withoutRefs(board, (call?.args as { title: string } | undefined)?.title ?? ""));
      if (!title) return res.status(422).send({ message: nothingDone(answer.text, "The model didn't suggest a name") });
      for (let attempt = 1; ; attempt++) {
        const slug = nextFree(title, attempt);
        try {
          // only while auto-title may still act: a rename since, in this tab or another, wins
          const { count } = await prismaClient.room.updateMany({ where: { id, adminId: userId, autoTitle: true }, data: { slug, autoTitle: false } });
          if (count === 0) return res.status(409).send({ message: "This board already has a name" });
          return res.send({ slug, previous: room.slug });
        } catch (err: any) {
          if (err?.code !== "P2002") throw err;
          if (attempt === TITLE_TRIES) return res.status(409).send({ message: "A canvas with that name already exists" });
        }
      }
    });
  });

  return router;
}
