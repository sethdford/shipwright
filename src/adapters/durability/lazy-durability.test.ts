import { expect, test } from "bun:test";
import { type ConnectedStore, LazyDurability } from "./lazy-durability";
import { SqliteDurability } from "./sqlite";

function counted(fail: (attempt: number) => boolean) {
  const seen = { connects: 0, closes: 0 };
  const connect = async (): Promise<ConnectedStore> => {
    seen.connects++;
    if (fail(seen.connects)) throw new Error("no route to host");
    const store = SqliteDurability.open(":memory:");
    const close = async () => {
      seen.closes++;
      store.close();
    };
    return { durability: store, close };
  };
  return { seen, store: new LazyDurability(connect) };
}

test("connects on first use, once, and closes what it opened", async () => {
  const { seen, store } = counted(() => false);
  expect(seen.connects).toBe(0);
  await Promise.all([
    store.journal.read("a"),
    store.queue.outcome("b"),
    store.signals.take("a", "b"),
  ]);
  expect(seen).toEqual({ connects: 1, closes: 0 });
  await store.close();
  expect(seen.closes).toBe(1);
});

test("a store that was never used has nothing to close", async () => {
  const { seen, store } = counted(() => false);
  await store.close();
  expect(seen).toEqual({ connects: 0, closes: 0 });
});

test("a failed connection fails the call, and the next call tries again", async () => {
  const { store } = counted((attempt) => attempt === 1);
  expect(await store.journal.read("a")).toEqual({
    ok: false,
    error: {
      kind: "failed",
      message: "the shared database is not available: no route to host",
    },
  });
  expect(await store.journal.read("a")).toEqual({ ok: true, value: [] });
  await store.close();
});
