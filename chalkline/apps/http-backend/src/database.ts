import { prismaClient } from "@repo/db-package/client";

const ATTEMPTS = 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wakes the database at startup, as ws-backend does: a fresh process's first connection can fail. Never throws: a query connects again on demand. */
export async function connectDatabase(connect = () => prismaClient.$connect(), wait = pause): Promise<void> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await connect();
      console.log("[api] database connected");
      return;
    } catch (err) {
      const code = (err as { errorCode?: unknown } | null)?.errorCode;
      console.warn(`[api] could not connect to the database (attempt ${attempt}/${ATTEMPTS}${typeof code === "string" ? `, ${code}` : ""})`);
      if (attempt < ATTEMPTS) await wait(1000 * attempt);
    }
  }
  console.error("[api] starting without a database connection; the next query will try again");
}
