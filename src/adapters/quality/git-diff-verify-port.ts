/** Git worktree + process adapter implementing `DiffVerifyPort`. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiffVerifyPort, DiffVerifyReport, ProbeRunOutput } from "../../contexts/quality";
import type { Durability } from "../../shared/kernel/durability";
import { err, ok } from "../../shared/kernel/result";
import { durabilityFailure } from "../../shared/kernel/work-lease";
import { BunProcessRunner } from "../process/bun-process-runner";
import { withStateLease } from "../state/state-lease";

export class GitDiffVerifyPort implements DiffVerifyPort {
  private readonly runner = new BunProcessRunner({ reapGroup: true });

  constructor(
    private readonly cwdFn: () => string = () => process.cwd(),
    private readonly durability?: Durability,
  ) {}

  nowIso(): string {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  private async runProbe(
    cwd: string,
    argv: readonly string[],
    timeoutMs: number,
  ): Promise<ProbeRunOutput> {
    const start = Date.now();
    const res = await this.runner.run({ argv: [...argv], cwd, timeoutMs });
    return {
      exitCode: res.exitCode,
      stdout: res.stdout,
      stderr: res.stderr,
      durationMs: Date.now() - start,
      timedOut: res.timedOut,
    };
  }

  runInCurrentTree(argv: readonly string[], timeoutMs: number): Promise<ProbeRunOutput> {
    return this.runProbe(this.cwdFn(), argv, timeoutMs);
  }

  async runInBaseWorktree(
    baseRef: string,
    argv: readonly string[],
    timeoutMs: number,
  ): Promise<ProbeRunOutput | null> {
    const repoDir = this.cwdFn();
    const scratch = mkdtempSync(join(tmpdir(), "sw-diff-verify-"));
    const wtDir = join(scratch, "base");
    try {
      const add = await this.runner.run({
        argv: ["git", "worktree", "add", "--detach", "--force", wtDir, baseRef],
        cwd: repoDir,
        timeoutMs: 15_000,
      });
      if (add.exitCode !== 0) return null;
      return await this.runProbe(wtDir, argv, timeoutMs);
    } finally {
      await this.runner
        .run({
          argv: ["git", "worktree", "remove", "--force", wtDir],
          cwd: repoDir,
          timeoutMs: 10_000,
        })
        .catch(() => {});
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  async recordReport(report: DiffVerifyReport): Promise<void> {
    const dur = this.durability;
    if (!dur) return;
    await withStateLease(dur, "diff-verify-runs", async (fence) => {
      const res = await dur.journal.append(fence, {
        type: "quality.diff_verify",
        at: report.generatedAt,
        data: {
          baseRef: report.baseRef,
          verdict: report.verdict,
          exitCodeChanged: report.exitCodeChanged,
          stdoutChanged: report.stdoutChanged,
          latencyDeltaPct: report.latencyDeltaPct,
        },
      });
      return res.ok ? ok(undefined) : err(durabilityFailure(res.error));
    });
  }
}
