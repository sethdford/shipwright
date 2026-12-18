/** Application use case for `shipwright diff-verify` (F2: ports only). */
import type { DiffVerifyIO, DiffVerifyPort } from "../diff-verify-ports";
import {
  compareProbeRuns,
  parseDiffVerifyArgs,
  renderDiffVerifyHelp,
  renderDiffVerifyReport,
} from "../domain/diff-verify";

export async function runDiffVerify(
  args: readonly string[],
  port: DiffVerifyPort,
  io: DiffVerifyIO,
): Promise<number> {
  const parsed = parseDiffVerifyArgs(args);
  if (parsed.help) {
    io.out(renderDiffVerifyHelp());
    return 0;
  }
  if (parsed.probeCmd.length === 0) {
    io.err(
      "✗ Provide a probe command after `--`, e.g. `shipwright diff-verify -- bun run probe.ts`",
    );
    return 1;
  }
  const baseOut = await port.runInBaseWorktree(parsed.baseRef, parsed.probeCmd, parsed.timeoutMs);
  if (baseOut === null) {
    io.err(`✗ Could not create ephemeral worktree for base ref: ${parsed.baseRef}`);
    return 1;
  }
  const headOut = await port.runInCurrentTree(parsed.probeCmd, parsed.timeoutMs);
  const report = compareProbeRuns(baseOut, headOut, {
    generatedAt: port.nowIso(),
    baseRef: parsed.baseRef,
    probeCmd: parsed.probeCmd,
    options: {
      ignoreWhitespace: parsed.ignoreWhitespace,
      ignoreJsonKeys: parsed.ignoreJsonKeys,
      maxSlowdownPct: parsed.maxSlowdownPct,
    },
  });
  await port.recordReport(report);
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderDiffVerifyReport(report));
  return report.verdict === "regression" ? 1 : 0;
}
