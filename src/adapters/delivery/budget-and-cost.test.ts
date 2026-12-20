import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ok } from "../../shared/kernel/result";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityCostStore } from "../state/durability-cost-store";
import { CommandPipelineDeployAdapter, DurabilityCostRecorder } from "./budget-and-cost";

let env: TestEnv | undefined;
afterEach(() => {
  env?.cleanup();
  env = undefined;
});

describe("DurabilityCostRecorder and CommandPipelineDeployAdapter", () => {
  test("DurabilityCostRecorder persists cost entries to Durability without bash sw-cost.sh", async () => {
    env = createTestEnv();
    using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
    const recorder = new DurabilityCostRecorder(
      durability,
      { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir },
      undefined,
      undefined,
      () => new Date("2026-12-20T18:00:00Z"),
    );
    await recorder.record({
      inputTokens: 100_000,
      outputTokens: 20_000,
      model: "sonnet",
      issueNumber: "#9067",
      costUsd: 0,
    });
    const store = new DurabilityCostStore(durability, env.home);
    const rows = await store.readCostEntries();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.model).toBe("sonnet");
    expect(rows[0]?.issue).toBe("9067");
    expect(rows[0]?.costUsd).toBeGreaterThan(0);
    expect(rows[0]?.costSource).toBe("estimated");
  });

  test("CommandPipelineDeployAdapter executes configured deploy command and fails closed on failure", async () => {
    const okAdapter = new CommandPipelineDeployAdapter(
      { run: async () => ok({ passed: true, tail: "deployed", timedOut: false }) },
      "bun run deploy",
      "staging",
    );
    const res = await okAdapter.deploy({
      repoRoot: "/repo",
      branch: "feat/x",
      baseBranch: "main",
      prUrl: "https://github.com/org/repo/pull/1",
      issueNumber: "1",
      environment: "production",
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.deployed).toBe(true);
      expect(res.value.environment).toBe("staging");
    }

    const failAdapter = new CommandPipelineDeployAdapter(
      { run: async () => ok({ passed: false, tail: "boom", timedOut: false }) },
      "bun run deploy",
    );
    const failed = await failAdapter.deploy({
      repoRoot: "/repo",
      branch: "feat/x",
      baseBranch: "main",
      prUrl: "https://github.com/org/repo/pull/1",
      issueNumber: "1",
      environment: "production",
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.message).toContain("boom");
  });
});
