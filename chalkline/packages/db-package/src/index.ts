import { PrismaClient, Prisma } from "@prisma/client";
import { createGuard, isRead, retryOnce } from "@repo/backend-common/resilience";

/**
 * The database client, with a circuit breaker in front of every query.
 *
 * Postgres is the dependency the whole application leans on: every route and
 * every drawing action ends up here. It is also the one most able to be slow
 * rather than down - Neon suspends when idle, and a cold start is seconds of
 * nothing. Without a bound on that, requests queue, the connection pool
 * empties, and the queue keeps growing because new requests arrive faster
 * than old ones drain. Endpoints needing no data get slow too, because they
 * are stuck behind the same exhausted pool.
 *
 * Applied as a client extension rather than at the call sites: there are
 * dozens of those across two services, and one of them forgetting the
 * wrapper is exactly the hole this is meant to close.
 */

// Tunables (env overrides).
const TIMEOUT_MS = Number(process.env.DB_TIMEOUT_MS) > 0 ? Number(process.env.DB_TIMEOUT_MS) : 8000;
const CONCURRENCY = Number(process.env.DB_CONCURRENCY) > 0 ? Number(process.env.DB_CONCURRENCY) : 10;
const QUEUE_LIMIT = Number(process.env.DB_QUEUE_LIMIT) > 0 ? Number(process.env.DB_QUEUE_LIMIT) : 50;
const SLOW_MS = Number(process.env.DB_SLOW_MS) > 0 ? Number(process.env.DB_SLOW_MS) : 4000;
const OPEN_MS = Number(process.env.DB_OPEN_MS) > 0 ? Number(process.env.DB_OPEN_MS) : 10000;
export const dbGuard = createGuard({
  name: "postgres",

  // Long enough for a Neon cold start to succeed, short enough that a caller
  // is not holding a socket open for a minute. This frees the *caller*; the
  // query keeps running and keeps its pooled connection until it finishes,
  // which is why the concurrency cap below matters as much.
  timeoutMs: TIMEOUT_MS,

  // Roughly the pool size. Past this, callers wait; past the queue limit they
  // are refused at once. An unbounded queue is how a slow dependency becomes
  // unbounded memory and answers nobody is waiting for any more.
  concurrency: CONCURRENCY,
  queueLimit: QUEUE_LIMIT,

  // A query slower than this counts against the circuit even when it
  // succeeds. Waiting for an unhealthy dependency to start erroring before
  // reacting means reacting after the damage.
  slowCallMs: SLOW_MS,

  failureThreshold: 0.5,
  minimumCalls: 5,
  openMs: OPEN_MS,
  halfOpenTrials: 3,

  onStateChange: (from, to, name) => {
    console.warn(`[resilience] ${name}: ${from} -> ${to}`);
  },
});

// Prisma gives up starting a transaction after 2s, less than a Neon cold start: wait as long as any query may
const base = new PrismaClient({ transactionOptions: { maxWait: TIMEOUT_MS } });

// P1001: no connection could be opened. A read runs once more. A write never does: one that reported P1001
// may have been stored all the same (ws-backend measured three). A failed start-up is another error, untouched here
const unreached = (err: unknown) => (err as { code?: unknown } | null)?.code === "P1001";

export const prismaClient = base.$extends({
  query: {
    async $allOperations({ operation, args, query }) {
      const run = () => dbGuard.run(() => query(args));
      return isRead(operation) ? retryOnce(run, unreached) : run();
    },
  },
});

/**
 * Re-exported for callers that build a parameterised raw statement.
 *
 * `Prisma.sql` and `Prisma.join` are how a batched write gets a variable
 * number of rows into one statement without concatenating strings - every
 * value stays a bound parameter, so the row count can vary and the query
 * still cannot be injected into.
 */
export { Prisma };
