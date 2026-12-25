/** Filesystem + git + process adapter implementing `MutationPort`. */

import { readFileSync, writeFileSync } from "node:fs";
import type { MutationPort, MutationReport, MutationTestResult } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { err, ok } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";

export class FsMutationPort implements MutationPort {
  private readonly runner = new BunProcessRunner({ reapGroup: true });

  constructor(
    private readonly cwdFn: () => string = () => process.cwd(),
    private readonly durability?: Durability,
  ) {}

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  async gitDiff(baseRef: string): Promise<string | null> {
    const res = await this.runner.run({
      argv: ["git", "diff", "-U0", baseRef],
      cwd: this.cwdFn(),
      timeoutMs: 10_000,
    });
    return res.exitCode === 0 ? res.stdout : null;
  }

  readTextFile(path: string): string | null {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }

  writeTextFile(path: string, content: string): void {
    writeFileSync(path, content, "utf8");
  }

  async runTest(argv: readonly string[], timeoutMs: number): Promise<MutationTestResult> {
    const start = Date.now();
    const res = await this.runner.run({
      argv: [...argv],
      cwd: this.cwdFn(),
      timeoutMs,
    });
    return {
      passed: !res.timedOut && res.exitCode === 0,
      timedOut: res.timedOut,
      durationMs: Date.now() - start,
      stderr: res.stderr,
    };
  }

  async recordReport(report: MutationReport): Promise<void> {
    const dur = this.durability;
    if (!dur) return;
    await withStateLease(dur, "mutation-runs", async (fence) => {
      const res = await dur.journal.append(fence, {
        type: "quality.mutation_run",
        at: report.generatedAt,
        data: {
          baseRef: report.baseRef,
          total: report.total,
          killed: report.killed,
          survived: report.survived,
          timedOut: report.timedOut,
          scorePct: report.scorePct,
          verdict: report.verdict,
        },
      });
      return res.ok ? ok(undefined) : err(durabilityFailure(res.error));
    });
  }
}
