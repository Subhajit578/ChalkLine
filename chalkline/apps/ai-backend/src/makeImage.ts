import { Router, type RequestHandler } from "express";
import { AiImageSchema } from "@repo/common/types";
import { isLoggedIn } from "@repo/backend-common/auth";
import { ImageRefused, MAX_STORAGE_BYTES_PER_USER, STORAGE_FULL, storedBytes, storeImage } from "@repo/db-package/files";
import { cleanDescription } from "./describe";
import { markKeyUsed, resolveImageModel } from "./keys";
import { createLLM } from "./llm";
import { firstIssue, isOnBoard, run, sendShapes } from "./routes";

/** How wide a made image lands on the board. */
export const MADE_IMAGE_WIDTH = 480;

/** `POST /ai/image`: an image made from words, stored like an upload and placed like a drawing, with Undo. */
export function imageRoutes(limits: RequestHandler[]): Router {
  const router = Router();

  router.post("/ai/image", isLoggedIn, ...limits, async (req, res) => {
    const parsed = AiImageSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: firstIssue(parsed.error) });
    const { roomId, prompt } = parsed.data;
    const userId = req.userId!;
    await run(res, "make that image", async (signal) => {
      if (!(await isOnBoard(userId, roomId))) return res.status(404).send({ message: "Invalid Room Id" });
      const target = await resolveImageModel(userId);
      // a full account can't keep it, so it isn't paid for; checked again once its size is known
      if ((await storedBytes(userId)) >= MAX_STORAGE_BYTES_PER_USER) return res.status(413).send({ message: STORAGE_FULL });
      const made = await createLLM(target).image({ prompt, signal });
      await markKeyUsed(target.keyId);
      const bytes = Buffer.from(made.base64, "base64");
      if ((await storedBytes(userId)) + bytes.length > MAX_STORAGE_BYTES_PER_USER) return res.status(413).send({ message: STORAGE_FULL });
      let stored;
      try {
        // what was asked for is what's in it, for anyone who can't see it and for the AI reading the board
        stored = await storeImage(bytes, userId, { altText: cleanDescription(prompt) });
      } catch (err) {
        if (!(err instanceof ImageRefused)) throw err;
        return err.status === 413
          ? res.status(422).send({ message: "The image made is over 5 MB, too large to keep - try again" })
          : res.status(502).send({ message: "The model sent something that isn't an image - try again" });
      }
      const height = Math.max(1, Math.round((MADE_IMAGE_WIDTH * stored.height) / stored.width));
      const shapes = [{ type: "image", data: { x: 0, y: 0, width: MADE_IMAGE_WIDTH, height, hash: stored.hash, color: "ink" } }];
      return sendShapes(res, userId, roomId, shapes, { diagram: "image", usage: { input: 0, output: 0 } });
    });
  });

  return router;
}
