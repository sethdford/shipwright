import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { decideRoute, extractFeatures, type RoutingOutcome } from "../../contexts/intelligence";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityRoutingLog, ROUTING_RUN_ID } from "./durability-routing-log";
import { appendStateEntry } from "./state-lease";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

const decision = decideRoute(
  {
    id: "rt-a-1",
    at: "2026-11-26T00:00:00.000Z",
    mode: "shadow",
    issue: 1,
    inputs: {
      features: extractFeatures({ title: "docs: typo", body: "", labels: [] }),
      overrides: {},
    },
  },
  [],
);
const outcome: RoutingOutcome = {
  kind: "outcome",
  schema: 1,
  decisionId: "rt-a-1",
  at: "2026-11-26T01:00:00.000Z",
  result: "success",
  costUsd: 1.25,
  pr: 7,
};

test("an empty journal reads as empty; appends round-trip across reopen", async () => {
  env = createTestEnv();
  const dbPath = join(env.stateDir, "durability.db");
  {
    using durability = SqliteDurability.open(dbPath);
    const log = new DurabilityRoutingLog(durability);
    expect(await log.read()).toEqual({ ok: true, value: [] });
    expect((await log.append(decision)).ok).toBe(true);
    expect((await log.append(outcome)).ok).toBe(true);
  }
  {
    using durability = SqliteDurability.open(dbPath);
    const back = await new DurabilityRoutingLog(durability).read();
    expect(back.ok && back.value).toEqual([decision, outcome]);
  }
});

test("a malformed journal entry fails the read and names its sequence number", async () => {
  env = createTestEnv();
  using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
  const log = new DurabilityRoutingLog(durability);
  await log.append(decision);
  await appendStateEntry(durability, ROUTING_RUN_ID, "routing.outcome", "2026-11-26T01:00:00Z", {
    kind: "outcome",
    schema: 1,
  });
  const r = await log.read();
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error.message).toContain(`${ROUTING_RUN_ID}#2`);
});
