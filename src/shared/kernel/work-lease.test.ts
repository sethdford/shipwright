import { expect, test } from "bun:test";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { err, ok } from "./result";
import { claimWork, durabilityFailure, withWorkLease } from "./work-lease";

const request = {
  pool: "steward:pr-7",
  dedupeKey: "steward:pr-7:push",
  workerId: "a",
  leaseMs: 60_000,
  held: "PR #7 is held",
};
const queueAt = () => createInMemoryDurability(() => 0).queue;

test("one worker holds the lease until its work is done", async () => {
  const queue = queueAt();
  const inside = await withWorkLease(queue, request, async () => {
    const second = await claimWork(queue, { ...request, workerId: "b" });
    expect(second).toEqual(err({ kind: "transient", message: "PR #7 is held" }));
    return ok("done");
  });
  expect(inside).toEqual(ok("done"));
  expect((await claimWork(queue, request)).ok).toBe(true);
});

test("the lease comes back when the work fails or throws", async () => {
  const queue = queueAt();
  const failure = err({ kind: "failed" as const, message: "no" });
  expect(await withWorkLease(queue, request, async () => failure)).toEqual(failure);
  const thrown = withWorkLease(queue, request, () => Promise.reject(new Error("boom")));
  await expect(thrown).rejects.toThrow("boom");
  expect((await claimWork(queue, request)).ok).toBe(true);
});

test("a store that fails says why, and no work is done", async () => {
  const down = err({ kind: "stale_fence" as const, message: "old" });
  const real = queueAt();
  const queue = {
    enqueue: real.enqueue.bind(real),
    complete: real.complete.bind(real),
    claim: async () => down,
  };
  const result = await withWorkLease(queue, request, async () => {
    throw new Error("must not run");
  });
  expect(result).toEqual(err({ kind: "failed", message: "stale_fence: old" }));
});

test("only failures that may pass keep their kind", () => {
  expect(durabilityFailure({ kind: "transient", message: "busy" }).kind).toBe("transient");
  expect(durabilityFailure({ kind: "not_found", message: "gone" }).kind).toBe("not_found");
  expect(durabilityFailure({ kind: "duplicate", message: "two" })).toEqual({
    kind: "failed",
    message: "duplicate: two",
  });
});
