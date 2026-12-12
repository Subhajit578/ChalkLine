import { Router, type RequestHandler, type Response } from "express";
import type { z } from "zod";
import { prismaClient } from "@repo/db-package/client";
import { mintGeneration } from "@repo/backend-common/generation";
import { AiDrawSchema, AiTidySchema } from "@repo/common/types";
import { isLoggedIn } from "../middleware";
import { markKeyUsed, resolveModel } from "./keys";
import { createLLM, validateToolCalls } from "./llm";
import { ProviderError } from "./providers";
import { allConnected, DRAW_TOOLS, toShapes } from "./drawTools";
import { TIDY_TOOLS } from "./tidyTools";
import { DRAW_SYSTEM, TIDY_SYSTEM, tidyPrompt } from "./prompts";
import type { GenerateRequest } from "./types";

const MOCK_PAUSE_MS = 1500;
const MODEL_SAID_MAX = 300;

const firstIssue = (error: z.ZodError) => error.issues[0]?.message ?? "Check what you sent and try again";

async function isOnBoard(userId: string, roomId: string) {
  const room = await prismaClient.room.findUnique({
    where: { id: Number(roomId) },
    select: { adminId: true, members: { where: { userId }, select: { id: true } } },
  });
  return room !== null && (room.adminId === userId || room.members.length > 0);
}

/** One request on the user's default key and model. */
async function ask(userId: string, request: GenerateRequest) {
  const target = await resolveModel(userId);
  // the mock answers at once; a pause lets the "asking ChalkLine AI" badge show in development
  if (target.provider === "mock") await new Promise((resolve) => setTimeout(resolve, MOCK_PAUSE_MS));
  request.signal?.throwIfAborted();
  const answer = await createLLM(target).generate(request);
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

export function aiRoutes(limiter: RequestHandler): Router {
  const router = Router();

  router.post("/ai/draw", isLoggedIn, limiter, async (req, res) => {
    const parsed = AiDrawSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt } = parsed.data;
    const userId = req.userId!;
    await run(res, "draw that", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const answer = await ask(userId, { system: DRAW_SYSTEM, prompt, tools: DRAW_TOOLS, maxTokens: 4096, signal, finished: allConnected });
      const { valid, rejected } = validateToolCalls(DRAW_TOOLS, answer.toolCalls);
      const { shapes, dropped } = toShapes(valid);
      if (shapes.length === 0) {
        return res.status(422).send({ message: nothingDone(answer.text, "The model didn't draw anything - try a different model in AI keys") });
      }
      const { generationId, ids, ticket } = mintGeneration({ owner: userId, roomId, shapes });
      return res.send({
        generationId,
        ticket,
        shapes: shapes.map((shape, i) => ({ id: ids[i]!, ...shape })),
        rejected: rejected + dropped,
        usage: answer.usage,
      });
    });
  });

  router.post("/ai/tidy", isLoggedIn, limiter, async (req, res) => {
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

  return router;
}
