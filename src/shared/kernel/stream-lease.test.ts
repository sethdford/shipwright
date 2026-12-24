import { expect, test } from "bun:test";
import { createInMemoryDurability } from "../../testing/in-memory-durability";
import { claimStream } from "./stream-lease";

const request = (who: string, sleep?: (ms: number) => Promise<void>) => ({
  ...{ stream: "daemon:events", workerId: who, leaseMs: 10_000, dedupeKey: who },
  ...(sleep ? { sleep } : {}),
});

async function held() {
  const durability = createInMemoryDurability(() => 0);
  const first = await claimStream(durability, request("a"));
  if (!first.ok || !first.value) throw new Error("expected the lease");
  return { durability, fence: first.value.fence };
}

test("a writer that finds the stream held waits until it is free", async () => {
  const { durability, fence } = await held();
  let waits = 0;
  const second = await claimStream(
    durability,
    request("b", async () => {
      waits += 1;
      if (waits === 3) await durability.queue.complete(fence, "succeeded");
    }),
  );
  expect(second.ok && second.value?.workerId).toBe("b");
  expect(waits).toBe(3);
});

test("a stream that stays held gives no lease, at once when the writer can't wait", async () => {
  const { durability } = await held();
  expect(await claimStream(durability, request("b"))).toEqual({ ok: true, value: null });
  let waits = 0;
  const waiting = request("c", async () => {
    waits += 1;
  });
  expect(await claimStream(durability, waiting)).toEqual({ ok: true, value: null });
  expect(waits).toBe(49);
});
