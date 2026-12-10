import { afterEach, describe, test } from "bun:test";
import { join } from "node:path";
import { durabilityContract } from "../../../testing/contracts/durability-contract";
import { createTestEnv } from "../../../testing/test-env";
import { SqliteDurability } from "./index";

describe("durability contract: bun:sqlite (file-backed)", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  const factory = (now: () => number) => {
    const env = createTestEnv();
    const store = SqliteDurability.open(join(env.stateDir, "durability.db"), { now });
    cleanups.push(() => {
      store.close();
      env.cleanup();
    });
    return store;
  };

  for (const c of durabilityContract) test(c.name, () => c.run(factory));
});
