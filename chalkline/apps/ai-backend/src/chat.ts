import { Router, type RequestHandler } from "express";
import { prismaClient } from "@repo/db-package/client";
import { AiAskSchema } from "@repo/common/types";
import { isLoggedIn } from "@repo/backend-common/auth";
import { askStream, firstIssue, isOnBoard, run } from "./routes";
import { freeAllowance } from "./house";
import { ProviderError } from "./providers";
import { boardText } from "./boardText";
import { boardDescriptions } from "./describe";
import { ASK_SYSTEM, CRITIQUE_SYSTEM, SUMMARY_SYSTEM, askPrompt } from "./prompts";
import { checksOf } from "./checks";

/** Messages of yours a board keeps, and how many of the newest the model reads again. */
export const CHAT_KEPT = 100;
export const CHAT_HISTORY = 10;

const SYSTEMS = { ask: ASK_SYSTEM, summary: SUMMARY_SYSTEM, critique: CRITIQUE_SYSTEM };

const roomOf = (id: string | undefined) => (/^[1-9]\d{0,8}$/.test(id ?? "") ? Number(id) : null);

/**
 * Your private chat with the AI about a board. Every query is scoped by the
 * caller's own id: nothing here can name someone else's messages.
 */
export function chatRoutes(aiLimits: RequestHandler[], chatLimiter: RequestHandler): Router {
  const router = Router();

  router.get("/ai/chat/:roomId", isLoggedIn, chatLimiter, async (req, res) => {
    const userId = req.userId!;
    const roomId = roomOf(req.params.roomId);
    try {
      if (roomId === null || !(await isOnBoard(userId, String(roomId)))) return res.status(404).send({ message: "Invalid Room Id" });
      const newest = await prismaClient.aiMessage.findMany({
        where: { roomId, userId },
        orderBy: { id: "desc" },
        take: CHAT_KEPT,
        select: { id: true, role: true, text: true, createdAt: true },
      });
      return res.send({ messages: newest.reverse() });
    } catch {
      return res.status(500).send({ message: "Could not load your chat" });
    }
  });

  // no membership check: anyone may delete their own words, even from a board they've left
  router.delete("/ai/chat/:roomId", isLoggedIn, chatLimiter, async (req, res) => {
    const roomId = roomOf(req.params.roomId);
    if (roomId === null) return res.status(404).send({ message: "Invalid Room Id" });
    try {
      await prismaClient.aiMessage.deleteMany({ where: { roomId, userId: req.userId! } });
      return res.status(204).send();
    } catch {
      return res.status(500).send({ message: "Could not clear your chat" });
    }
  });

  router.post("/ai/ask", isLoggedIn, ...aiLimits, freeAllowance(), async (req, res) => {
    const parsed = AiAskSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, question, board, kind } = parsed.data;
    const userId = req.userId!;
    const mine = { roomId: Number(roomId), userId };
    // one statement, so the question and its answer land together, in that order; then your newest CHAT_KEPT stay
    const keep = async (answer: string) => {
      await prismaClient.aiMessage.createMany({ data: [{ ...mine, role: "user", text: question }, { ...mine, role: "assistant", text: answer }] });
      const oldestKept = await prismaClient.aiMessage.findFirst({ where: mine, orderBy: { id: "desc" }, skip: CHAT_KEPT - 1, select: { id: true } });
      if (oldestKept) await prismaClient.aiMessage.deleteMany({ where: { ...mine, id: { lt: oldestKept.id } } });
    };
    // the answer as NDJSON: a line per piece of text, then done or an error
    const line = (value: object) => res.write(`${JSON.stringify(value)}\n`);
    let said = "";
    await run(res, "answer that", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      // a summary or critique stands on its own; a question may follow up on the chat so far
      const history = kind !== "ask" ? [] : await prismaClient.aiMessage.findMany({ where: mine, orderBy: { id: "desc" }, take: CHAT_HISTORY, select: { role: true, text: true } });
      const found = kind === "critique" ? checksOf(board) : [];
      const pictures = await boardDescriptions(board, userId);
      const request = { system: SYSTEMS[kind], prompt: askPrompt(boardText(board, pictures), history.reverse(), question, found), maxTokens: 4096, signal };
      try {
        const answer = await askStream(userId, request, (text) => {
          if (!res.headersSent) {
            // until the first piece, a refusal is an ordinary JSON error; from here on it is a line
            res.status(200).set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
            res.flushHeaders();
          }
          said += text;
          line({ text });
        });
        const text = answer.text.trim();
        if (!text) throw new ProviderError("The model didn't answer - try again, or another model in AI keys", 422);
        await keep(text);
        line({ done: true, usage: answer.usage });
        res.end();
      } catch (err) {
        if (signal.aborted) {
          // stopped, or the tab went away: what arrived is kept
          if (said.trim()) await keep(`${said.trim()} (stopped)`).catch(() => console.error("[ai] could not keep a stopped answer"));
          throw err;
        }
        if (!res.headersSent) throw err;
        if (!(err instanceof ProviderError)) console.error("[ai] answer that failed:", err instanceof Error ? err.message : "unknown error");
        line({ error: err instanceof ProviderError ? err.message : "Could not answer that" });
        res.end();
      }
    });
  });

  return router;
}
