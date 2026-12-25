import { expect, test } from "bun:test";
import type { FenceToken } from "../../../shared/kernel/durability";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { PIPELINE_LEASE_MS, withLeaseKeepAlive, withPulse } from "./pipeline-lease";

async function claimed(now: () => number) {
  const durability = createInMemoryDurability(now);
  await durability.queue.enqueue({ pool: "p", runId: "r", dedupeKey: "k", payload: {} });
  const lease = await durability.queue.claim("p", "w", PIPELINE_LEASE_MS);
  if (!lease.ok || !lease.value) throw new Error("claim failed");
  return { durability, fence: lease.value.fence as FenceToken };
}

const yieldOnce = () => new Promise<void>((r) => setImmediate(r));

test("keeps the pipeline lease live through a stage longer than the lease (#9060 run 5)", async () => {
  let clock = 1_700_000_000_000;
  const { durability, fence } = await claimed(() => clock);
  const sleep = async (ms: number) => {
    clock += ms;
    await yieldOnce();
  };
  const start = clock;
  const out = await withLeaseKeepAlive({ durability, sleep, now: () => clock }, fence, async () => {
    while (clock < start + 2 * PIPELINE_LEASE_MS) await yieldOnce();
    return "built";
  });
  expect(out).toBe("built");
  const after = await durability.queue.heartbeat(fence, PIPELINE_LEASE_MS);
  expect(after.ok).toBe(true);
});

test("without the renewal the same stage leaves a stale fence", async () => {
  let clock = 1_700_000_000_000;
  const { durability, fence } = await claimed(() => clock);
  clock += 2 * PIPELINE_LEASE_MS;
  const after = await durability.queue.heartbeat(fence, PIPELINE_LEASE_MS);
  expect(after.ok).toBe(false);
});

test("runs the stage as is when no sleep port is wired", async () => {
  const { durability, fence } = await claimed(() => 1_700_000_000_000);
  expect(await withLeaseKeepAlive({ durability, now: () => 1 }, fence, async () => 7)).toBe(7);
});

test("an instant sleep double ends the keep-alive instead of spinning", async () => {
  const { durability, fence } = await claimed(() => 1_700_000_000_000);
  const ports = { durability, now: () => 1, sleep: async () => {} };
  const out = await withLeaseKeepAlive(ports, fence, async () => {
    await new Promise((r) => setTimeout(r, 20));
    return "done";
  });
  expect(out).toBe("done");
});

test("a run tells twice a minute at which stage it is, and works on when that fails", async () => {
  let clock = 0;
  const told: string[] = [];
  const pulse = {
    beat: async ({ runId, stage }: { runId: string; stage: string }) => {
      told.push(`${runId} ${stage}`);
      throw new Error("the disk is full");
    },
    end: async () => undefined,
  };
  const sleep = async (ms: number) => {
    clock += ms;
    await yieldOnce();
  };
  const run = { runId: "r", issueNumber: "7" };
  const out = await withPulse({ sleep, now: () => clock, pulse }, run, "build", async () => {
    while (clock < 65_000) await yieldOnce();
    return "built";
  });
  expect(out).toBe("built");
  expect(told).toEqual(["r build", "r build", "r build"]);
});
