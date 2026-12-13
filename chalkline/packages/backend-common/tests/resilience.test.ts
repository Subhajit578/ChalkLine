import { test } from "node:test";
import assert from "node:assert/strict";
import { isRead, retryOnce } from "@repo/backend-common/resilience";

const unreached = (err: unknown) => (err as { code?: string }).code === "P1001";
const failing = (...errors: object[]) => {
  let calls = 0;
  const fn = async () => {
    const err = errors[calls++];
    if (err) throw err;
    return "rows";
  };
  return { fn, calls: () => calls };
};

test("retryOnce: a call that never reached its dependency runs once more", async () => {
  const call = failing({ code: "P1001" });
  assert.equal(await retryOnce(call.fn, unreached), "rows");
  assert.equal(call.calls(), 2);
});

test("retryOnce: any other failure isn't repeated, and a second failure is the caller's", async () => {
  const other = failing({ code: "P2002" });
  await assert.rejects(retryOnce(other.fn, unreached), { code: "P2002" });
  assert.equal(other.calls(), 1);
  const twice = failing({ code: "P1001" }, { code: "P1001", message: "again" });
  await assert.rejects(retryOnce(twice.fn, unreached), { message: "again" });
  assert.equal(twice.calls(), 2);
});

test("isRead: only operations that can't change anything, and never raw SQL", () => {
  for (const read of ["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]) {
    assert.equal(isRead(read), true, read);
  }
  for (const write of ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany", "$executeRaw", "$queryRaw", "$queryRawUnsafe"]) {
    assert.equal(isRead(write), false, write);
  }
});
