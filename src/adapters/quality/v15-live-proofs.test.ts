import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ensureNativeCrateBinary } from "./v14-native-helper";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

describe("v15.0 live closed-loop proofs (ADR-0040)", () => {
  test("Pillar 1: real Lean 4.37.1 --trust=0 -> ExportCic -> zero-crate Rust CIC kernel accepts valid export and rejects tampered export", async () => {
    const env = createTestEnv();
    try {
      const runner = new BunProcessRunner();
      const probe = await runner
        .run({ argv: ["lean", "--version"], timeoutMs: 5_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
      if (probe.exitCode !== 0) return;

      const dualBin = await ensureNativeCrateBinary("dual-kernel-rs");
      const bridgeRes = await runner.run({
        argv: [
          "env",
          `HOME=${env.home}`,
          "bun",
          join(REPO_ROOT, "src/cli.ts"),
          "prove",
          "dual-kernel",
          "--lean4-bridge",
          "--json",
        ],
        cwd: REPO_ROOT,
        timeoutMs: 60_000,
      });
      expect(bridgeRes.exitCode).toBe(0);
      const report = JSON.parse(bridgeRes.stdout.trim()) as {
        passed: boolean;
        declarationsChecked: number;
        theoremsVerified: number;
        exportedLines: number;
        exportSha256: string;
      };
      expect(report.passed).toBe(true);
      expect(report.declarationsChecked).toBe(9);
      expect(report.theoremsVerified).toBe(8);
      expect(report.exportedLines).toBeGreaterThan(100);
      expect(report.exportSha256).toMatch(/^[0-9a-f]{64}$/);

      // Tamper test: mutate a real Lean 4 exported proof term (#EL ... #EV 0 -> #EV 1) -> Rust CIC MUST reject!
      const exportPath = join(env.home, ".shipwright/lean4-cic-bridge/live-lean4.export");
      const raw = readFileSync(exportPath, "utf8");
      const tampered = raw.replace("#EV 0", "#EV 99");
      expect(tampered).not.toBe(raw);
      const badPath = join(env.root, "tampered-lean4.export");
      writeFileSync(badPath, tampered);
      const badRun = await runner.run({
        argv: [dualBin, "--cic-check", badPath],
        timeoutMs: 10_000,
      });
      expect(badRun.exitCode).toBe(1);
      expect(badRun.stdout).toContain('"PASS":false');
    } finally {
      env.cleanup();
    }
  }, 60_000);
});
