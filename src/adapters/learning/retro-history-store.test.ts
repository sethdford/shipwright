import { expect, test } from "bun:test";
import { adapterWorld } from "../../testing/adapter-world";
import { RetroHistoryStore } from "./retro-history-store";

test("reads the event log, and lists the saved reports, the newest first", async () => {
  const world = adapterWorld(() => ({ stdout: "https://github.com/o/r.git\n" }));
  const env = { HOME: world.env.home };
  const store = new RetroHistoryStore(env, world.runner, world.env.root);
  expect(await store.listRetroFiles()).toEqual([]);
  expect(await store.readEvents()).toEqual([]);
  await store.saveRetroReport("retro-2026-12-01.md", "a");
  await store.saveRetroReport("retro-2026-12-02.md", "b");
  expect(await store.listRetroFiles()).toEqual(["retro-2026-12-02.md", "retro-2026-12-01.md"]);
  expect(await store.repoName()).toBe("o/r");
  expect(store.nowIso()).toMatch(/^\d{4}-\d\d-\d\dT[\d:]+Z$/);
});
