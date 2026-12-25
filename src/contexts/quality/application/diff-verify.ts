/** Application use case for `shipwright diff-verify` (F2: ports only). */
import type { DiffVerifyIO, DiffVerifyPort } from "../diff-verify-ports";
import {
  compareProbeRuns,
  type DiffVerifyReport,
  type ProbeRunOutput,
  parseDiffVerifyArgs,
  renderDiffVerifyHelp,
  renderDiffVerifyReport,
} from "../domain/diff-verify";

const SLOW_RUNS = 3;

const optionsOf = (parsed: ReturnType<typeof parseDiffVerifyArgs>, port: DiffVerifyPort) => ({
  generatedAt: port.nowIso(),
  baseRef: parsed.baseRef,
  probeCmd: parsed.probeCmd,
  options: {
    ignoreWhitespace: parsed.ignoreWhitespace,
    ignoreJsonKeys: parsed.ignoreJsonKeys,
    maxSlowdownPct: parsed.maxSlowdownPct,
  },
});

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
  const compare = (base: ProbeRunOutput, head: ProbeRunOutput) =>
    compareProbeRuns(base, head, optionsOf(parsed, port));
  let report: DiffVerifyReport | null = null;
  // A busy machine makes one measurement slow, so only a slowdown that comes back counts.
  for (let i = 0; i < SLOW_RUNS && (report === null || report.latencyRegressed); i++) {
    const base = await port.runInBaseWorktree(parsed.baseRef, parsed.probeCmd, parsed.timeoutMs);
    if (base === null) {
      io.err(`✗ Could not create ephemeral worktree for base ref: ${parsed.baseRef}`);
      return 1;
    }
    report = compare(base, await port.runInCurrentTree(parsed.probeCmd, parsed.timeoutMs));
  }
  if (report === null) return 1;
  await port.recordReport(report);
  io.out(parsed.json ? JSON.stringify(report, null, 2) : renderDiffVerifyReport(report));
  return report.verdict === "regression" ? 1 : 0;
}
