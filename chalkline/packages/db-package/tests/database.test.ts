import { test } from "node:test";
import assert from "node:assert/strict";
import { connectDatabase } from "../src/database";

test("connectDatabase tries three times, a second and then two apart, and never throws", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  let calls = 0;
  const refused = () => Object.assign(new Error("Can't reach database server"), { errorCode: "P1001" });

  await connectDatabase(async () => { if (++calls < 3) throw refused(); }, wait);
  assert.deepEqual([calls, waits], [3, [1000, 2000]]);

  calls = 0;
  waits.length = 0;
  await connectDatabase(async () => { calls++; throw refused(); }, wait);
  assert.deepEqual([calls, waits], [3, [1000, 2000]]);
});
