import { test } from "node:test";
import assert from "node:assert/strict";
import { isRead, retryOnce, retryUnlessLanded } from "@repo/backend-common/resilience";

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

test("retryUnlessLanded: a failed write runs again only when nothing was stored", async () => {
  // reported a failure, stored all the same: not written a second time
  const stored = failing({ code: "P1001" });
  await retryUnlessLanded(stored.fn, async () => true);
  assert.equal(stored.calls(), 1);
  // truly lost: one more try, and the check is handed the error
  const lost = failing({ code: "P1001" });
  let seen: unknown;
  await retryUnlessLanded(lost.fn, async (err) => {
    seen = err;
    return false;
  });
  assert.equal(lost.calls(), 2);
  assert.deepEqual(seen, { code: "P1001" });
  // a second failure is the caller's, and so is a check that fails
  const twice = failing({ code: "P1001" }, { code: "P1001", message: "again" });
  await assert.rejects(retryUnlessLanded(twice.fn, async () => false), { message: "again" });
  assert.equal(twice.calls(), 2);
  const unchecked = failing({ code: "P1001" });
  await assert.rejects(retryUnlessLanded(unchecked.fn, async () => { throw new Error("no answer"); }), { message: "no answer" });
  assert.equal(unchecked.calls(), 1);
});

test("isRead: only operations that can't change anything, and never raw SQL", () => {
  for (const read of ["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]) {
    assert.equal(isRead(read), true, read);
  }
  for (const write of ["create", "createMany", "update", "updateMany", "upsert", "delete", "deleteMany", "$executeRaw", "$queryRaw", "$queryRawUnsafe"]) {
    assert.equal(isRead(write), false, write);
  }
});
