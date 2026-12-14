import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type Request, type Response } from "express";
import { atOnce } from "../../src/ai/atOnce";

const SAID = "Two of your AI requests are still running - wait for one to finish";

/** One request through the limit: whether it got through, what it was told if not, and a way to end it. */
function send(limit: ReturnType<typeof atOnce>, userId: string) {
  const replies: { code: number; body: unknown }[] = [];
  const res = Object.assign(new EventEmitter(), { status: (code: number) => ({ send: (body: unknown) => void replies.push({ code, body }) }) });
  let passed = false;
  limit({ userId } as unknown as Request, res as unknown as Response, () => void (passed = true));
  return { passed, replies, close: () => res.emit("close") };
}

test("a third request is refused while two are running, and one that ends frees its slot", () => {
  const limit = atOnce(2, SAID);
  const [first, second, third] = [send(limit, "ann"), send(limit, "ann"), send(limit, "ann")];
  assert.deepEqual([first.passed, second.passed, third.passed], [true, true, false]);
  assert.deepEqual(third.replies, [{ code: 429, body: { message: SAID } }]);
  assert.deepEqual(first.replies, []);
  first.close();
  assert.equal(send(limit, "ann").passed, true);
  assert.equal(send(limit, "ann").passed, false);
});

test("a refused request holds no slot, so its closing frees nothing", () => {
  const running = new Map<string, number>();
  const limit = atOnce(2, SAID, running);
  send(limit, "ann");
  send(limit, "ann");
  const refused = send(limit, "ann");
  refused.close();
  assert.equal(running.get("ann"), 2);
  assert.equal(send(limit, "ann").passed, false);
});

test("two people don't share a count", () => {
  const limit = atOnce(2, SAID);
  send(limit, "ann");
  send(limit, "ann");
  assert.equal(send(limit, "ann").passed, false);
  assert.equal(send(limit, "bo").passed, true);
});

test("a count never goes below zero, and someone idle leaves nothing behind", () => {
  const running = new Map<string, number>();
  const limit = atOnce(2, SAID, running);
  const [first, second] = [send(limit, "ann"), send(limit, "ann")];
  assert.equal(running.get("ann"), 2);
  first.close();
  // a response closes once; a second "close" must not free a second slot
  first.close();
  assert.equal(running.get("ann"), 1);
  second.close();
  assert.equal(running.size, 0);
  const [third, fourth, fifth] = [send(limit, "ann"), send(limit, "ann"), send(limit, "ann")];
  assert.deepEqual([third.passed, fourth.passed, fifth.passed], [true, true, false]);
});

test("over a real connection, a request the browser gives up on frees its slot, as one that finishes does", { timeout: 15_000 }, async () => {
  const running = new Map<string, number>();
  const held: Response[] = [];
  const app = express();
  app.use((req, _res, next) => {
    req.userId = "ann";
    next();
  });
  app.get("/slow", atOnce(2, SAID, running), (_req, res) => void held.push(res));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/slow`;
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 200 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(ready(), "timed out waiting");
  };
  try {
    const gaveUp = new AbortController();
    const first = fetch(url, { signal: gaveUp.signal }).catch(() => null);
    await until(() => held.length === 1);
    const second = fetch(url);
    await until(() => held.length === 2);
    // with a limit that let it through it would wait for ever, so it's given three seconds
    const third = await fetch(url, { signal: AbortSignal.timeout(3000) });
    assert.equal(third.status, 429);
    assert.deepEqual(await third.json(), { message: SAID });

    gaveUp.abort();
    await first;
    await until(() => running.get("ann") === 1);
    held[1]!.send("done");
    assert.equal((await second).status, 200);
    await until(() => running.size === 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
