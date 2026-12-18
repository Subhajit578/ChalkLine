import { randomUUID } from "node:crypto";
import { Router, type RequestHandler, type Response } from "express";
import { prismaClient } from "@repo/db-package/client";
import { MAX_AI_KEYS, SaveAiKeySchema, UpdateAiKeySchema } from "@repo/common/types";
import { isLoggedIn } from "@repo/backend-common/auth";
import { decryptKey, encryptKey, type Sealed } from "./vault";
import { EMBED_MODELS, isProvider, listModels, PROVIDER_NAMES, ProviderError, splitModels, type Provider } from "./providers";
import capabilities from "./capabilities.json";
import { FREE_KEY_ID, freeAiOn } from "./house";

type Capability = { tools?: boolean; vision?: boolean };
const CAPABILITIES = capabilities as Record<string, Capability>;

/** Models the capability check found cannot call tools, so cannot draw. */
const cannotDraw = (provider: string, models: string[]) =>
  models.filter((m) => CAPABILITIES[`${provider}:${m}`]?.tools === false);

/** Whether a model can be shown an image: unless the capability check found it can't. */
export const canSee = (provider: string, model: string) => CAPABILITIES[`${provider}:${model}`]?.vision !== false;

const MASKED = {
  id: true,
  provider: true,
  label: true,
  baseUrl: true,
  last4: true,
  defaultModel: true,
  imageModel: true,
  isDefault: true,
  createdAt: true,
  lastUsedAt: true,
} as const;

type MaskedRow = { provider: string; last4: string } & Record<string, unknown>;

const present = (row: MaskedRow) => ({
  ...row,
  providerName: PROVIDER_NAMES[row.provider as Provider] ?? row.provider,
  masked: `••••${row.last4}`,
});

function fail(res: Response, err: unknown, what: string) {
  if (err instanceof ProviderError) return res.status(err.status).send({ message: err.message });
  console.error(`[ai-keys] ${what} failed:`, err instanceof Error ? err.message : "unknown error");
  return res.status(500).send({ message: `Could not ${what}` });
}

/** A stored key in plain text, or a refusal its owner can act on: one sealed under another AI_KEYS_SECRET never opens again. */
export function unseal(row: Sealed & { id: string; label: string }, userId: string) {
  try {
    return decryptKey(row, { userId, keyId: row.id });
  } catch (err) {
    console.warn("[ai-keys] a stored key could not be decrypted:", err instanceof Error ? err.message : "unknown error");
    throw new ProviderError(`“${row.label}” can't be read any more - delete it in AI keys and add it again`, 400);
  }
}

/** A user's key in plain text, for one provider call. Null if it isn't theirs. */
export async function openKey(userId: string, keyId: string) {
  const row = await prismaClient.aiKey.findFirst({ where: { id: keyId, userId } });
  if (!row) return null;
  return { row, apiKey: unseal(row, userId) };
}

/**
 * ChalkLine's free AI, as a target: freeLLM picks the real model per request. It says "gemini"
 * because pictures only go to Gemini's free models, and annotating reads boxes by provider.
 */
export const FREE_TARGET = { keyId: FREE_KEY_ID, provider: "gemini" as Provider, model: "free", apiKey: "", baseUrl: null as string | null };

/** Which key and model a request runs on: the one asked for, else the user's default key and its model; with no key, free AI when it's on. */
export async function resolveModel(userId: string, keyId?: string, model?: string) {
  const row = keyId
    ? await prismaClient.aiKey.findFirst({ where: { id: keyId, userId } })
    : await prismaClient.aiKey.findFirst({ where: { userId }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });
  if (!row && !keyId && freeAiOn()) return FREE_TARGET;
  if (!row) throw new ProviderError("Add an AI key first: Dashboard → your account → AI keys", 400);
  const chosen = model ?? row.defaultModel;
  if (!chosen) throw new ProviderError(`Choose a model for “${row.label}” in AI keys`, 400);
  return {
    keyId: row.id,
    provider: row.provider as Provider,
    model: chosen,
    apiKey: unseal(row, userId),
    baseUrl: row.baseUrl,
  };
}

/** Which key and model make images: the default key if it has an images model, else the first that does. */
export async function resolveImageModel(userId: string) {
  const row = await prismaClient.aiKey.findFirst({
    where: { userId, imageModel: { not: null } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  if (!row) throw new ProviderError("To make images, add an OpenAI or Gemini key and choose its Images model in AI keys", 400);
  return {
    keyId: row.id,
    provider: row.provider as Provider,
    model: row.imageModel!,
    apiKey: unseal(row, userId),
    baseUrl: row.baseUrl,
  };
}

/**
 * Which key embeds for search by meaning: the default key if its provider
 * can, else the first that can; null when none can, which is the usual
 * case and no error. The model is ChalkLine's choice, not the key's.
 */
export async function resolveEmbedKey(userId: string) {
  const row = await prismaClient.aiKey.findFirst({
    where: { userId, provider: { in: Object.keys(EMBED_MODELS) } },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  });
  const model = row && EMBED_MODELS[row.provider as Provider];
  if (!row || !model) return null;
  return { keyId: row.id, provider: row.provider as Provider, model, apiKey: unseal(row, userId), baseUrl: row.baseUrl };
}

export async function markKeyUsed(keyId: string) {
  if (keyId === FREE_KEY_ID) return;
  await prismaClient.aiKey.update({ where: { id: keyId }, data: { lastUsedAt: new Date() } }).catch(() => {});
}

/** `checkLimits`: what saving a key and listing its models go through, the two requests that call the provider. */
export function aiKeyRoutes(checkLimits: RequestHandler[]): Router {
  const router = Router();

  router.get("/ai/keys", isLoggedIn, async (req, res) => {
    try {
      const keys = await prismaClient.aiKey.findMany({
        where: { userId: req.userId! },
        select: MASKED,
        orderBy: { createdAt: "asc" },
      });
      return res.send({ keys: keys.map(present) });
    } catch (err) {
      return fail(res, err, "load your AI keys");
    }
  });

  router.post("/ai/keys", isLoggedIn, ...checkLimits, async (req, res) => {
    const parsed = SaveAiKeySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: parsed.error.issues[0]?.message ?? "Invalid key" });
    const { provider, label, apiKey } = parsed.data;
    if (!isProvider(provider)) return res.status(400).send({ message: "That provider isn't supported" });
    const baseUrl = provider === "openai-compatible" ? parsed.data.baseUrl : undefined;
    const userId = req.userId!;

    try {
      const count = await prismaClient.aiKey.count({ where: { userId } });
      if (count >= MAX_AI_KEYS) {
        return res.status(400).send({ message: `You can keep up to ${MAX_AI_KEYS} keys - delete one first` });
      }
      const { models, imageModels } = splitModels(provider, await listModels(provider, apiKey, baseUrl));
      const id = randomUUID();
      const sealed = encryptKey(apiKey, { userId, keyId: id });
      const key = await prismaClient.aiKey.create({
        data: { id, userId, provider, label, baseUrl, ...sealed, last4: apiKey.slice(-4), isDefault: count === 0 },
        select: MASKED,
      });
      return res.status(201).send({ key: present(key), models, imageModels, cannotDraw: cannotDraw(provider, models) });
    } catch (err) {
      return fail(res, err, "save that key");
    }
  });

  router.patch("/ai/keys/:id", isLoggedIn, async (req, res) => {
    const parsed = UpdateAiKeySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).send({ message: parsed.error.issues[0]?.message ?? "Invalid change" });
    const userId = req.userId!;
    const id = req.params.id;
    const { isDefault, ...fields } = parsed.data;
    try {
      const key = await prismaClient.$transaction(async (tx) => {
        const found = await tx.aiKey.findFirst({ where: { id, userId }, select: { id: true } });
        if (!found) return null;
        if (isDefault) await tx.aiKey.updateMany({ where: { userId, NOT: { id } }, data: { isDefault: false } });
        return tx.aiKey.update({ where: { id }, data: { ...fields, ...(isDefault && { isDefault }) }, select: MASKED });
      });
      if (!key) return res.status(404).send({ message: "No such key" });
      return res.send({ key: present(key) });
    } catch (err) {
      return fail(res, err, "update that key");
    }
  });

  router.delete("/ai/keys/:id", isLoggedIn, async (req, res) => {
    const userId = req.userId!;
    try {
      const gone = await prismaClient.$transaction(async (tx) => {
        const found = await tx.aiKey.findFirst({ where: { id: req.params.id, userId }, select: { id: true, isDefault: true } });
        if (!found) return false;
        await tx.aiKey.delete({ where: { id: found.id } });
        if (found.isDefault) {
          const next = await tx.aiKey.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { id: true } });
          if (next) await tx.aiKey.update({ where: { id: next.id }, data: { isDefault: true } });
        }
        return true;
      });
      if (!gone) return res.status(404).send({ message: "No such key" });
      return res.status(204).send();
    } catch (err) {
      return fail(res, err, "delete that key");
    }
  });

  router.get("/ai/keys/:id/models", isLoggedIn, ...checkLimits, async (req, res) => {
    try {
      const opened = await openKey(req.userId!, String(req.params.id));
      if (!opened) return res.status(404).send({ message: "No such key" });
      const provider = opened.row.provider as Provider;
      const { models, imageModels } = splitModels(provider, await listModels(provider, opened.apiKey, opened.row.baseUrl));
      await markKeyUsed(opened.row.id);
      return res.send({ models, imageModels, cannotDraw: cannotDraw(opened.row.provider, models) });
    } catch (err) {
      return fail(res, err, "list that key's models");
    }
  });

  return router;
}
