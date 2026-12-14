import { test } from "node:test";
import assert from "node:assert/strict";
import type { RequestHandler, Router } from "express";
import { aiRoutes } from "../../src/ai/routes";
import { chatRoutes } from "../../src/ai/chat";
import { aiKeyRoutes } from "../../src/ai/keys";

type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: unknown }[] } };
/** Each route of a router as "POST /path", with what a request to it goes through, in order. */
const routesOf = (router: Router) =>
  (router as unknown as { stack: Layer[] }).stack.flatMap((layer) =>
    layer.route ? [{ name: `${Object.keys(layer.route.methods)[0]!.toUpperCase()} ${layer.route.path}`, through: layer.route.stack.map((l) => l.handle) }] : [],
  );
const pass = (): RequestHandler => (_req, _res, next) => next();

test("every route that calls a model goes through all four limits, in order, no other AI route goes through any, and a key check goes through its own two", () => {
  // storage reads its settings as it loads, and the image route stores what it makes
  for (const name of ["STORAGE_BUCKET", "STORAGE_PUBLIC_BASE", "STORAGE_ACCESS_KEY_ID", "STORAGE_SECRET_ACCESS_KEY"]) process.env[name] ??= "test";
  const { imageRoutes } = require("../../src/ai/makeImage") as typeof import("../../src/ai/makeImage");

  const limits = [pass(), pass(), pass(), pass()];
  const own = pass();
  const model = [...routesOf(aiRoutes(limits)), ...routesOf(imageRoutes(limits)), ...routesOf(chatRoutes(limits, own))];
  const keyLimits = [pass(), pass()];
  const keys = routesOf(aiKeyRoutes(keyLimits));

  const limited = model.filter((r) => limits.some((l) => r.through.includes(l)));
  assert.deepEqual(limited.map((r) => r.name).sort(), [
    "POST /ai/annotate",
    "POST /ai/ask",
    "POST /ai/brainstorm",
    "POST /ai/draw",
    "POST /ai/handwriting",
    "POST /ai/image",
    "POST /ai/tidy",
    "POST /ai/title",
    "POST /ai/words",
  ]);
  // straight after the login check, which the limits need for whose request it is
  for (const r of limited) assert.deepEqual(limits.map((l) => r.through.indexOf(l)), [1, 2, 3, 4], r.name);
  // a route added to these files that calls a model is a POST: none may be without its limits
  assert.deepEqual(model.filter((r) => r.name.startsWith("POST ")).map((r) => r.name).sort(), limited.map((r) => r.name).sort());
  // reading or clearing your chat keeps its own limit, and so do keys
  assert.deepEqual(model.filter((r) => !limited.includes(r)).map((r) => r.name).sort(), ["DELETE /ai/chat/:roomId", "GET /ai/chat/:roomId"]);
  assert.ok(keys.length > 0 && keys.every((r) => !limits.some((l) => r.through.includes(l))));
  // a key check calls the provider: saving a key and listing its models go through both key limits, a person's then an address's
  const checked = keys.filter((r) => keyLimits.some((l) => r.through.includes(l)));
  assert.deepEqual(checked.map((r) => r.name).sort(), ["GET /ai/keys/:id/models", "POST /ai/keys"]);
  for (const r of checked) assert.deepEqual(keyLimits.map((l) => r.through.indexOf(l)), [1, 2], r.name);
});
