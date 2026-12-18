import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { isAllowedOrigin } from "@repo/backend-common/config";
import { perUserLimit } from "@repo/backend-common/auth";
import { connectDatabase } from "@repo/db-package/database";
import { prismaClient, dbGuard } from "@repo/db-package/client";
import { aiKeyRoutes } from "./keys";
import { aiRoutes } from "./routes";
import { imageRoutes } from "./makeImage";
import { chatRoutes } from "./chat";
import { describeRoutes } from "./describe";
import { atOnce } from "./atOnce";
import { searchRoutes } from "./search/routes";
import { freeRoutes } from "./house";

/**
 * ChalkLine AI: every route that calls a model, the AI keys, and search across boards.
 * A server of its own, so slow model calls never hold up the main API.
 */
const app = express();

// proxies in front of this process, so rate limits see the real address; as in http-backend
const proxyHops =
  process.env.TRUST_PROXY !== undefined
    ? Number(process.env.TRUST_PROXY)
    : process.env.NODE_ENV === "production" ? 1 : 0;
app.set("trust proxy", Number.isInteger(proxyHops) && proxyHops >= 0 ? proxyHops : 0);

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    return callback(null, isAllowedOrigin(origin));
  },
  credentials: true,
}));
// after cors(), so a body refused as unreadable or too large still reaches the browser with its message;
// an image to annotate and pictures of handwriting travel in the body, everything else keeps express's 100 KB
app.use(["/ai/annotate", "/ai/handwriting"], express.json({ limit: "3mb" }));
app.use(express.json());

const aiLimiter = perUserLimit(60 * 1000, 10, "Slow down - wait a minute before asking the AI again");
const aiKeyLimiter = perUserLimit(10 * 60 * 1000, 20, "Too many key checks - wait a few minutes");
/** By address too: a key check calls the provider, and every guest account made from one address would otherwise get twenty. */
const aiKeyAddressLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many key checks from this network - wait a few minutes" },
});
/** Reading and clearing your chat, not asking: that goes through aiLimiter. */
const chatLimiter = perUserLimit(60 * 1000, 60, "Too many chat requests - wait a moment");
const searchLimiter = perUserLimit(60 * 1000, 30, "Too many searches - wait a moment");
/** The upload routes' own pace: they ask once for each picture uploaded. */
const describeLimiter = perUserLimit(10 * 60 * 1000, 120, "Too many pictures to describe - wait a few minutes");

// Model calls are paid for by the caller's own key, so these protect the server, not anyone's bill.
// shortcut: every count here lives in this process's memory, move them to a shared store when the AI server runs as more than one
const aiDayLimiter = perUserLimit(24 * 60 * 60 * 1000, 500, "That's 500 AI requests in a day - the limit resets within 24 hours");
/** By address, since twenty guest accounts made from one would otherwise get 200 a minute between them. */
const aiAddressLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Too many AI requests from this network - wait a minute" },
});
/** What every route that calls a model goes through. At once is last, so a request a rate limit refuses never holds a running slot. */
const aiLimits = [aiLimiter, aiDayLimiter, aiAddressLimiter, atOnce(2, "Two of your AI requests are still running - wait for one to finish")];

app.get("/health", (_req, res) => {
  res.send({ ok: true, dependencies: [dbGuard.snapshot] });
});

app.use(aiKeyRoutes([aiKeyLimiter, aiKeyAddressLimiter]));
app.use(freeRoutes(chatLimiter));
app.use(aiRoutes(aiLimits));
app.use(imageRoutes(aiLimits));
app.use(chatRoutes(aiLimits, chatLimiter));
app.use(describeRoutes(describeLimiter));
app.use(searchRoutes(searchLimiter));

/** A refused dependency is a 503 with Retry-After, a body the caller got wrong a 4xx; as in http-backend. */
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.name === "DependencyError") {
    const seconds = err.code === "open" ? 10 : 2;
    console.warn(`[resilience] refusing: ${err.dependency} ${err.code}`);
    return res.status(503).set("Retry-After", String(seconds)).send({
      message: "Busy right now - please try again in a moment",
      reason: err.code,
    });
  }
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) {
    return res.status(err.status).send({ message: "That request could not be read" });
  }
  console.error("[ai] unhandled:", err);
  return res.status(500).send({ message: "Something went wrong" });
});

const server = app.listen(Number(process.env.PORT) || 3002);
connectDatabase();

/** On SIGTERM: stop taking requests, let running ones finish, close the database pool. */
function shutdown(signal: string) {
  console.log(`[ai] ${signal} received, finishing in-flight requests`);
  server.close(() => {
    prismaClient.$disconnect().catch(() => {}).finally(() => process.exit(0));
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 10_000).unref();
}
process.once("SIGTERM", () => shutdown("SIGTERM"));
process.once("SIGINT", () => shutdown("SIGINT"));
