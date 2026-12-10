import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { NO_EVIDENCE, PRIOR_MODEL } from "../../contexts/quality";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityVerifierStore, VERIFIER_MODEL_RUN_ID } from "./durability-verifier-store";
import { appendStateEntry } from "./state-lease";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

test("missing model is null; save then load returns the latest across reopen", async () => {
  env = createTestEnv();
  const dbPath = join(env.stateDir, "durability.db");
  const first = { model: PRIOR_MODEL, evidence: NO_EVIDENCE };
  const second = {
    model: { ...PRIOR_MODEL, source: "trained" as const, examples: 25, trainedAtMs: 2_000 },
    evidence: { ...NO_EVIDENCE, examples: 25, merged: 20, unmerged: 5 },
  };
  {
    using durability = SqliteDurability.open(dbPath);
    const store = new DurabilityVerifierStore(durability);
    expect(await store.load()).toEqual({ ok: true, value: null });
    expect((await store.save(first)).ok).toBe(true);
    expect((await store.save(second)).ok).toBe(true);
  }
  {
    using durability = SqliteDurability.open(dbPath);
    expect(await new DurabilityVerifierStore(durability).load()).toEqual({
      ok: true,
      value: second,
    });
  }
});

test("an invalid entry in the journal is an error, not the prior", async () => {
  env = createTestEnv();
  using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
  await appendStateEntry(durability, VERIFIER_MODEL_RUN_ID, "verifier.model", "2026-11-26T00:00Z", {
    model: { version: 2 },
  });
  const r = await new DurabilityVerifierStore(durability).load();
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error.message).toContain(`${VERIFIER_MODEL_RUN_ID}#1`);
});
