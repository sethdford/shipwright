import { describe, expect, test } from "bun:test";
import { evaluateLiveGateMutations, runLiveGateMutatorCli } from "./live-gate-mutator";

describe("live-gate-mutator (v13.0 Pillar 1b)", () => {
  test("kills 10/10 live production gate mutations with 0/2 false positives", () => {
    const report = evaluateLiveGateMutations();
    expect(report.passed).toBe(true);
    expect(report.mutationsTotal).toBe(10);
    expect(report.mutationsKilled).toBe(10);
    expect(report.killRatePct).toBe(100);
    expect(report.cleanControlsTotal).toBe(2);
    expect(report.falsePositives).toBe(0);
    expect(report.cases.every((c) => c.passed)).toBe(true);
  });

  test("CLI outputs structured JSON and returns exit 0 on 100% kill rate", async () => {
    const lines: string[] = [];
    const code = await runLiveGateMutatorCli(["--json"], {
      out: (l) => lines.push(l),
      err: (l) => lines.push(l),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(lines.join("\n")) as { passed: boolean; killRatePct: number };
    expect(parsed.passed).toBe(true);
    expect(parsed.killRatePct).toBe(100);
  });
});
