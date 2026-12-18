import { Router, type RequestHandler } from "express";
import { prismaClient } from "@repo/db-package/client";
import { isLoggedIn } from "@repo/backend-common/auth";
import { createLLM, type LLM } from "./llm";
import { ProviderError, type Provider } from "./providers";
import type { GenerateRequest, Generation } from "./types";

/**
 * ChalkLine's free AI, for signed-in people with no key of their own: free-tier
 * keys the server holds, tried in order, each resting a while after it says no.
 * See Notes/FREE_AI_PLAN.md.
 */

/** Free uses a person gets a day (UTC). */
export const FREE_PER_DAY = 10;
/** Free requests a day that take no use (picking draw/ask/tidy, naming a board): enough for every use and more, but not endless. */
export const FREE_CHECKS_PER_DAY = 3 * FREE_PER_DAY;
/** Most free steps one request may call: a request every model turns down would otherwise spend one of each. */
export const FREE_TRIES = 4;
/** How long one free step may take before its first words: a free model that hangs is skipped, not waited on for minutes. */
export const FREE_STEP_MS = 60_000;
/** The key id a free target carries, so callers can tell it from a stored key. */
export const FREE_KEY_ID = "free";

/** `sees`: can be shown pictures. `small`: answers short requests with little thinking, or its thinking eats the answer. */
type Step = { env: string; provider: Provider; baseUrl?: string; model: string; sees?: boolean; small?: Record<string, unknown> };

const GROQ = "https://api.groq.com/openai/v1";
const OPENROUTER = "https://openrouter.ai/api/v1";
const LOW_EFFORT = { reasoning_effort: "low", include_reasoning: false };

// Groq first (fast, 100 a day per model), then OpenRouter's free models (50 a day in all), then Gemini (about 20 a day per
// model, kept last for words since pictures have nowhere else to go), then DeepSeek, the one that costs money.
// Qwen leads: it picks draw/ask/tidy right without thinking, and draws several shapes in one reply where gpt-oss draws
// one a round (so "three boxes" came out as one box). Pictures go to Gemini only: annotating reads boxes in Gemini's
// own way when the target says "gemini".
const STEPS: Step[] = [
  { env: "FREE_GROQ_KEY", provider: "openai-compatible", baseUrl: GROQ, model: "qwen/qwen3.8-27b" },
  { env: "FREE_GROQ_KEY", provider: "openai-compatible", baseUrl: GROQ, model: "openai/gpt-oss-120b", small: LOW_EFFORT },
  { env: "FREE_GROQ_KEY", provider: "openai-compatible", baseUrl: GROQ, model: "openai/gpt-oss-20b", small: LOW_EFFORT },
  { env: "FREE_OPENROUTER_KEY", provider: "openai-compatible", baseUrl: OPENROUTER, model: "z-ai/glm-5.3:free" },
  { env: "FREE_OPENROUTER_KEY", provider: "openai-compatible", baseUrl: OPENROUTER, model: "nvidia/nemotron-3-ultra-550b-a55b:free" },
  // 3 flash preview first: in testing 3.6 flash hung past a minute twice where it answered in seconds
  { env: "FREE_GEMINI_KEY", provider: "gemini", model: "gemini-3-flash-preview", sees: true },
  { env: "FREE_GEMINI_KEY", provider: "gemini", model: "gemini-3.5-flash-lite", sees: true },
  { env: "FREE_GEMINI_KEY", provider: "gemini", model: "gemini-3.6-flash", sees: true },
  {
    env: "FREE_DEEPSEEK_KEY",
    provider: "openai-compatible",
    baseUrl: "https://api.deepseek.com",
    model: process.env.FREE_DEEPSEEK_MODEL || "deepseek-chat",
  },
];

/** A short request: picking draw/ask/tidy, a title, a tidy. */
const SMALL_TOKENS = 1024;
/** Room a thinking model gets on top of a short request's limit: even thinking little, it can spend 20 tokens before a word. */
const SMALL_THINKING = 1024;

/** When each step may be tried again, by its place in STEPS. */
export const resting = new Map<number, number>();

/**
 * A step that said no rests: until midnight UTC when its day or credit is used up, a minute when busy,
 * five when down. A request it turned down (a misspelt tool, say) or found too large is that request's fault, so no rest.
 */
export function rest(index: number, err: unknown, now = Date.now()) {
  const status = err instanceof ProviderError ? err.status : 502;
  if (status === 400 || status === 413 || status === 422) return;
  const midnight = new Date(now).setUTCHours(24, 0, 0, 0);
  const forToday = err instanceof ProviderError && /for today|credit has run out|doesn't include this model/.test(err.message);
  resting.set(index, forToday ? midnight : now + (status === 429 ? 60_000 : 5 * 60_000));
}

/** The steps a request can go to now, in order. */
export function stepsFor(sight: boolean, now = Date.now()) {
  return STEPS.flatMap((step, index) => {
    const apiKey = process.env[step.env];
    if (!apiKey || (sight && !step.sees) || (resting.get(index) ?? 0) > now) return [];
    return [{ index, step, apiKey }];
  });
}

/** Whether free AI is on at all: some free key is set. */
export const freeAiOn = () => STEPS.some((step) => process.env[step.env]);

/**
 * A model that is each free step in turn: one that refuses (busy, its day
 * used up, a broken answer) rests and the next is asked. A stream moves on
 * only before its first words, since those are already on screen.
 */
export function freeLLM(): LLM {
  async function tryEach(req: GenerateRequest, call: (llm: LLM, req: GenerateRequest, answering: () => void) => Promise<Generation>, started = () => false) {
    const small = req.maxTokens <= SMALL_TOKENS;
    const steps = stepsFor(Boolean(req.images?.length));
    if (!steps.length) {
      throw new ProviderError(
        req.images?.length
          ? "ChalkLine's free AI can't read pictures right now - try again later, or add your own key in AI keys"
          : "ChalkLine's free AI is busy for today - try again later, or add your own key (a free Gemini or Groq key takes two minutes)",
        429,
      );
    }
    let last: unknown;
    for (const { index, step, apiKey } of steps.slice(0, FREE_TRIES)) {
      const extra = step.small && small ? { ...step.small, max_tokens: req.maxTokens + SMALL_THINKING } : undefined;
      const slow = new AbortController();
      const timer = setTimeout(() => slow.abort(), FREE_STEP_MS);
      const signal = req.signal ? AbortSignal.any([req.signal, slow.signal]) : slow.signal;
      try {
        return await call(createLLM({ provider: step.provider, baseUrl: step.baseUrl, model: step.model, apiKey, extra }), { ...req, signal }, () => clearTimeout(timer));
      } catch (err) {
        if (req.signal?.aborted || started()) throw err;
        // our own clock stopped it, not the person: this step is too slow today
        if (slow.signal.aborted) err = new ProviderError(`${step.model} took too long to answer`, 504);
        else if (err instanceof ProviderError && err.status === 499) throw err;
        console.warn(`[ai] free step ${step.model} said no:`, err instanceof Error ? err.message : "unknown error");
        rest(index, err);
        last = err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw last instanceof ProviderError && last.status === 429
      ? new ProviderError("ChalkLine's free AI is busy right now - try again in a minute, or add your own key in AI keys", 429)
      : new ProviderError("ChalkLine's free AI couldn't answer that - try again, or add your own key in AI keys", 502);
  }
  return {
    generate: (req) => tryEach(req, (llm, stepReq) => llm.generate(stepReq)),
    stream(req, onText) {
      let said = false;
      return tryEach(
        req,
        (llm, stepReq, answering) =>
          llm.stream(stepReq, (text) => {
            said = true;
            answering();
            onText(text);
          }),
        () => said,
      );
    },
    image: async () => {
      throw new ProviderError("Making images needs your own key - add an OpenAI or Gemini key in AI keys", 400);
    },
    embed: async () => {
      throw new ProviderError("Search by meaning needs your own key", 400);
    },
  };
}

/** The model for a target: the free chain for FREE_KEY_ID, else the target's own key. */
export const llmFor = (target: Parameters<typeof createLLM>[0] & { keyId: string }) => (target.keyId === FREE_KEY_ID ? freeLLM() : createLLM(target));

const today = () => new Date(new Date().toISOString().slice(0, 10));

/** Takes one of today's free uses: false when all are taken. One statement, so two tabs can't both take the last. */
export async function takeFreeUse(userId: string): Promise<boolean> {
  const rows = await prismaClient.$queryRaw<{ count: number }[]>`
    INSERT INTO "FreeAiUse" ("userId", "day", "count") VALUES (${userId}, ${today()}::date, 1)
    ON CONFLICT ("userId", "day") DO UPDATE SET "count" = "FreeAiUse"."count" + 1 WHERE "FreeAiUse"."count" < ${FREE_PER_DAY}
    RETURNING "count"`;
  return rows.length > 0;
}

/**
 * Takes one of today's free checks, which need a use left but don't spend one. False when none are left,
 * or no use is: then `spent` says which.
 */
export async function takeFreeCheck(userId: string): Promise<{ ok: true } | { ok: false; spent: boolean }> {
  const rows = await prismaClient.$queryRaw<{ checks: number }[]>`
    INSERT INTO "FreeAiUse" ("userId", "day", "count", "checks") VALUES (${userId}, ${today()}::date, 0, 1)
    ON CONFLICT ("userId", "day") DO UPDATE SET "checks" = "FreeAiUse"."checks" + 1
      WHERE "FreeAiUse"."checks" < ${FREE_CHECKS_PER_DAY} AND "FreeAiUse"."count" < ${FREE_PER_DAY}
    RETURNING "checks"`;
  return rows.length > 0 ? { ok: true } : { ok: false, spent: (await freeUsesLeft(userId)) === 0 };
}

/** Gives back a use whose request failed. */
export async function giveBackFreeUse(userId: string) {
  await prismaClient.freeAiUse.updateMany({ where: { userId, day: today(), count: { gt: 0 } }, data: { count: { decrement: 1 } } });
}

export async function freeUsesLeft(userId: string) {
  const row = await prismaClient.freeAiUse.findUnique({ where: { userId_day: { userId, day: today() } }, select: { count: true } });
  return Math.max(0, FREE_PER_DAY - (row?.count ?? 0));
}

const SPENT = `That's your ${FREE_PER_DAY} free AI requests for today - they come back at midnight UTC, or add your own key in AI keys for more`;
const SIGN_UP = "Sign up to use ChalkLine's free AI, or add your own key in AI keys";
const TOO_MANY_CHECKS = "That's a lot of free AI for one day - try again tomorrow, or add your own key in AI keys";

/** Who free AI is for: no key of their own, signed up, and free AI switched on. */
async function freeStatus(userId: string) {
  const user = await prismaClient.user.findUnique({ where: { id: userId }, select: { isGuest: true, _count: { select: { aiKeys: true } } } });
  return { ownKey: (user?._count.aiKeys ?? 0) > 0, guest: user?.isGuest ?? false, on: freeAiOn() };
}

/**
 * In front of a route that runs a model. Someone with their own key passes as before.
 * On free AI, `take` uses one of today's free uses; without it the route takes one of today's
 * checks instead, as picking draw/ask/tidy and naming a board do.
 * A use comes back when the request failed before a model answered. Not after a 422: that carries
 * the model's own words, and giving the use back would make them free without end.
 */
export function freeAllowance(take = true): RequestHandler {
  return async (req, res, next) => {
    try {
      const userId = req.userId!;
      const { ownKey, guest, on } = await freeStatus(userId);
      // no free AI: the route says to add a key, as it always did
      if (ownKey || !on) return next();
      if (guest) return res.status(403).send({ message: SIGN_UP });
      if (!take) {
        const check = await takeFreeCheck(userId);
        return check.ok ? next() : res.status(429).send({ message: check.spent ? SPENT : TOO_MANY_CHECKS });
      }
      if (!(await takeFreeUse(userId))) return res.status(429).send({ message: SPENT });
      res.on("finish", () => {
        if (res.statusCode >= 400 && res.statusCode !== 422) giveBackFreeUse(userId).catch(() => console.warn("[ai] could not give back a free use"));
      });
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/** What the app shows: whether free AI is there for this person, and how much of today is left. */
export function freeRoutes(limiter: RequestHandler): Router {
  const router = Router();
  router.get("/ai/free", isLoggedIn, limiter, async (req, res, next) => {
    try {
      const userId = req.userId!;
      const { ownKey, guest, on } = await freeStatus(userId);
      return res.send({ on, guest, ownKey, limit: FREE_PER_DAY, left: on && !guest ? await freeUsesLeft(userId) : 0 });
    } catch (err) {
      return next(err);
    }
  });
  return router;
}
