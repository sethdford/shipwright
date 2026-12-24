import { describe, test } from "bun:test";
import { durabilityContract } from "./contracts/durability-contract";
import { createInMemoryDurability } from "./in-memory-durability";

describe("durability contract: in-memory", () => {
  for (const c of durabilityContract) test(c.name, () => c.run(createInMemoryDurability));
});
