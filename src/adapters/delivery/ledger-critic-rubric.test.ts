import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { synthesizeCriticRubric } from "../../contexts/delivery";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { ArchiveRunLedger } from "../observability/archive-run-ledger";
import { LedgerCriticRubricAdapter } from "./ledger-critic-rubric";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("LedgerCriticRubricAdapter (Run-Ledger -> Probe-Critic)", () => {
  test("returns empty list when ledger directory does not exist", async () => {
    env = createTestEnv();
    const adapter = new LedgerCriticRubricAdapter({ SHIPWRIGHT_STATE_DIR: env.stateDir });
    expect(await adapter.loadRecentFailures()).toEqual([]);
  });

  test("aggregates real ArchiveRunLedger fence violations and failed outcomes into critic rubric checks", async () => {
    env = createTestEnv();
    const ledgerDir = join(env.stateDir, "ledger");
    const archive = new ArchiveRunLedger({ rootDir: ledgerDir, scope: "local" });
    const fence = { workId: "run-9074", workerId: "w1", epoch: 1, expiresAt: Date.now() + 60_000 };

    await archive.append(fence, {
      type: "fence_violation",
      at: "2026-12-21T10:00:00.000Z",
      data: { rule: "F10", detail: "Missing FenceToken on PR write" },
    });
    await archive.append(fence, {
      type: "outcome",
      at: "2026-12-21T10:05:00.000Z",
      data: { status: "failed", reason: "circuit_breaker progress stalled" },
    });
    await archive.append(fence, {
      type: "iteration",
      at: "2026-12-21T10:02:00.000Z",
      data: { iteration: 1, testsPassed: false, verdict: "test_gate_fail" },
    });

    const adapter = new LedgerCriticRubricAdapter({ SHIPWRIGHT_STATE_DIR: env.stateDir });
    const signals = await adapter.loadRecentFailures(10);
    expect(signals.length).toBe(3);

    const rubric = synthesizeCriticRubric(signals);
    const ids = rubric.map((c) => c.id);
    expect(ids).toContain("ledger-fence");
    expect(ids).toContain("ledger-stalled");
    expect(ids).toContain("ledger-parity");
  });
});
