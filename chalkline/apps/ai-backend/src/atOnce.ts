import type { RequestHandler } from "express";

/**
 * At most `max` of one person's requests running at a time (use behind
 * isLoggedIn). A request counts until its response closes, which covers one
 * that finished and one the browser gave up on. `running` is handed in only
 * by tests, to look at.
 */
export function atOnce(max: number, message: string, running = new Map<string, number>()): RequestHandler {
  return (req, res, next) => {
    const who = req.userId ?? "anonymous";
    const now = running.get(who) ?? 0;
    if (now >= max) {
      res.status(429).send({ message });
      return;
    }
    running.set(who, now + 1);
    res.once("close", () => {
      const left = (running.get(who) ?? 1) - 1;
      // gone at zero, so someone idle leaves nothing behind
      if (left > 0) running.set(who, left);
      else running.delete(who);
    });
    next();
  };
}
