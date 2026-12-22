import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

async function runCliJson(
  runner: BunProcessRunner,
  home: string,
  stateDir: string,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly data: Record<string, unknown> }> {
  const res = await runner.run({
    argv: [
      "env",
      `HOME=${home}`,
      `SHIPWRIGHT_STATE_DIR=${stateDir}`,
      "bun",
      join(REPO_ROOT, "src/cli.ts"),
      ...args,
    ],
    cwd: REPO_ROOT,
    timeoutMs: 30_000,
  });
  const data = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
  return { exitCode: res.exitCode, data };
}

describe("v16.0 Universal Control Plane — non-mocked live E2E proofs (all 6 Enterprise Packs)", () => {
  test("executes ops, data, iac, supply-chain, migrate, and comply live with Z3, SQLite F10 fencing, ELF64, seccomp & WOTS", async () => {
    const testEnv = createTestEnv();
    const runner = new BunProcessRunner();
    try {
      const ops = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "ops",
        "demo",
        "--json",
      ]);
      expect(ops.exitCode).toBe(0);
      expect(ops.data.passed).toBe(true);
      expect((ops.data.safeProof as { proved?: boolean })?.proved).toBe(true);
      expect(ops.data.breachCaught).toBe(true);

      const data = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "data",
        "demo",
        "--json",
      ]);
      expect(data.exitCode).toBe(0);
      expect(data.data.passed).toBe(true);
      expect(data.data.piiIfcProved).toBe(true);
      expect(data.data.piiLeakCaught).toBe(true);
      expect(data.data.invariantsProved).toBe(true);

      const iac = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "iac",
        "demo",
        "--json",
      ]);
      expect(iac.exitCode).toBe(0);
      expect(iac.data.passed).toBe(true);
      expect(iac.data.iacPolicyProved).toBe(true);
      expect(iac.data.hostileIacCaught).toBe(true);
      expect(iac.data.finopsRightSizingProved).toBe(true);

      const sc = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "supply-chain",
        "demo",
        "--json",
      ]);
      expect(sc.exitCode).toBe(0);
      expect(sc.data.passed).toBe(true);
      expect(sc.data.elfHardened).toBe(true);
      expect(sc.data.hermeticSandboxProved).toBe(true);
      expect(sc.data.wotsReceiptVerified).toBe(true);
      expect(sc.data.tamperRejected).toBe(true);

      const mig = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "migrate",
        "demo",
        "--json",
      ]);
      expect(mig.exitCode).toBe(0);
      expect(mig.data.passed).toBe(true);
      expect(mig.data.dualVersionSqliteOk).toBe(true);
      expect(mig.data.expandContractProved).toBe(true);
      expect(mig.data.unsafeLockCaught).toBe(true);

      const cmp = await runCliJson(runner, testEnv.home, testEnv.stateDir, [
        "comply",
        "demo",
        "--json",
      ]);
      expect(cmp.exitCode).toBe(0);
      expect(cmp.data.passed).toBe(true);
      expect(cmp.data.mlGateApproved).toBe(true);
      expect(cmp.data.silentArmDropBlocked).toBe(true);
      expect(cmp.data.ledgerConservationProved).toBe(true);
      expect(cmp.data.wotsBundleVerified).toBe(true);
      expect(cmp.data.tamperRejected).toBe(true);

      const telemetry = JSON.parse(
        readFileSync(join(testEnv.home, ".shipwright", "v16-telemetry.json"), "utf8"),
      ) as Record<string, unknown>;
      expect(telemetry.opsRemediationsProved).toBe(1);
      expect(telemetry.dataPipelinesProved).toBe(1);
      expect(telemetry.iacPlansProved).toBe(1);
      expect(telemetry.supplyChainReleasesProved).toBe(1);
      expect(telemetry.migrationsProved).toBe(1);
      expect(telemetry.complianceBundlesSigned).toBe(1);
    } finally {
      testEnv.cleanup();
    }
  }, 60_000);
});
