import { randomUUID } from "node:crypto";
import { Router, type RequestHandler, type Response } from "express";
import { prismaClient } from "@repo/db-package/client";
import { MAX_AI_KEYS, SaveAiKeySchema, UpdateAiKeySchema } from "@repo/common/types";
import { isLoggedIn } from "../middleware";
import { decryptKey, encryptKey } from "./vault";
import { isProvider, listModels, PROVIDER_NAMES, ProviderError, type Provider } from "./providers";
import capabilities from "./capabilities.json";

type Capability = { tools?: boolean };
const CAPABILITIES = capabilities as Record<string, Capability>;

/** Models the capability check found cannot call tools, so cannot draw. */
const cannotDraw = (provider: string, models: string[]) =>
  models.filter((m) => CAPABILITIES[`${provider}:${m}`]?.tools === false);

const MASKED = {
  id: true,
  provider: true,
  label: true,
  baseUrl: true,
  last4: true,
  defaultModel: true,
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

/** A user's key in plain text, for one provider call. Null if it isn't theirs. */
export async function openKey(userId: string, keyId: string) {
  const row = await prismaClient.aiKey.findFirst({ where: { id: keyId, userId } });
  if (!row) return null;
  const apiKey = decryptKey(row, { userId, keyId: row.id });
  return { row, apiKey };
}

/** Which key and model a request runs on: the one asked for, else the user's default key and its model. */
export async function resolveModel(userId: string, keyId?: string, model?: string) {
  const row = keyId
    ? await prismaClient.aiKey.findFirst({ where: { id: keyId, userId } })
    : await prismaClient.aiKey.findFirst({ where: { userId }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });
  if (!row) throw new ProviderError("Add an AI key first: Dashboard → your account → AI keys", 400);
  const chosen = model ?? row.defaultModel;
  if (!chosen) throw new ProviderError(`Choose a model for “${row.label}” in AI keys`, 400);
  return {
    keyId: row.id,
    provider: row.provider as Provider,
    model: chosen,
    apiKey: decryptKey(row, { userId, keyId: row.id }),
    baseUrl: row.baseUrl,
  };
}

export async function markKeyUsed(keyId: string) {
  await prismaClient.aiKey.update({ where: { id: keyId }, data: { lastUsedAt: new Date() } }).catch(() => {});
}

export function aiKeyRoutes(saveLimiter: RequestHandler): Router {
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

  router.post("/ai/keys", isLoggedIn, saveLimiter, async (req, res) => {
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
      const models = await listModels(provider, apiKey, baseUrl);
      const id = randomUUID();
      const sealed = encryptKey(apiKey, { userId, keyId: id });
      const key = await prismaClient.aiKey.create({
        data: { id, userId, provider, label, baseUrl, ...sealed, last4: apiKey.slice(-4), isDefault: count === 0 },
        select: MASKED,
      });
      return res.status(201).send({ key: present(key), models, cannotDraw: cannotDraw(provider, models) });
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

  router.get("/ai/keys/:id/models", isLoggedIn, saveLimiter, async (req, res) => {
    try {
      const opened = await openKey(req.userId!, String(req.params.id));
      if (!opened) return res.status(404).send({ message: "No such key" });
      const models = await listModels(opened.row.provider as Provider, opened.apiKey, opened.row.baseUrl);
      await markKeyUsed(opened.row.id);
      return res.send({ models, cannotDraw: cannotDraw(opened.row.provider, models) });
    } catch (err) {
      return fail(res, err, "list that key's models");
    }
  });

  return router;
}
