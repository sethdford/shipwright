/**
 * Pillar 4a (v12.0, ADR-0037): F2 CLI handler for `shipwright replay effect` — demonstrates
 * Algebraic Effect-Typed Capability Kernel recording and 100% offline deterministic replay.
 */
import {
  type EffectProgram,
  perform,
  replayEffectTrace,
  runEffectProgram,
} from "../../../shared/kernel/effect-kernel";

export interface EffectReplayCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_PIPELINE_KERNEL: EffectProgram<
  "read_repo" | "solve_z3" | "budget_debit" | "fenced_gh_write",
  string
> = function* () {
  const spec = (yield perform("read_repo", { path: "docs/spec.md" })) as string | null;
  const proof = (yield perform("solve_z3", { smt2: `(check-sat ; len=${spec?.length ?? 0})` })) as
    | "sat"
    | "unsat"
    | "unknown";
  const debit = (yield perform("budget_debit", { usd: 0.12, stage: "prove" })) as {
    allowed: boolean;
    remainingUsd: number;
  };
  if (proof !== "unsat" || !debit.allowed) return "HOLD";
  const write = (yield perform("fenced_gh_write", {
    fenceEpoch: 12,
    idempotencyKey: "pr-9112-pcc",
    action: "approve",
  })) as { applied: boolean; ref?: string };
  return write.applied ? `APPROVED:${write.ref}` : "SKIPPED";
};

export async function runEffectReplayCli(
  args: readonly string[],
  io: EffectReplayCliIO,
): Promise<number> {
  const json = args.includes("--json");
  const live = await runEffectProgram(DEMO_PIPELINE_KERNEL, {
    read_repo: () => "Invariant: retries <= 3",
    solve_z3: () => "unsat",
    budget_debit: () => ({ allowed: true, remainingUsd: 9.88 }),
    fenced_gh_write: () => ({ applied: true, ref: "sha-v12-pcc" }),
  });
  const replay = replayEffectTrace(DEMO_PIPELINE_KERNEL, live.trace);
  if (json) {
    io.out(JSON.stringify({ live, replay }, null, 2));
    return replay.deterministic ? 0 : 2;
  }
  io.out(
    `Effect-Kernel Time-Travel Replay: deterministic=${replay.deterministic} steps=${replay.stepsReplayed} value=${replay.value} (0 LLM calls)`,
  );
  return replay.deterministic ? 0 : 2;
}
