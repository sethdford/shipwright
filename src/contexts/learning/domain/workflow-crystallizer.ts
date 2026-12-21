/**
 * Pure F1 Neuro-Symbolic Workflow Crystallizer & Drift-Guarded Exact Executor
 * (arXiv:2610.33876, Oct 2026 + Advise, Execute, Verify, arXiv:2612.23805, Dec 15, 2026).
 *
 * Mines recurring high-success trajectories from the durable Run Ledger, compiles repeated action
 * sequences into 0-LLM-token deterministic playbooks with explicit pre/post-conditions, and guards
 * execution with strict drift detection — falling back to the LLM agent whenever drift triggers.
 */

export interface TrajectoryStep {
  readonly tool: string;
  readonly argPattern: string;
  readonly exitCode: number;
}

export interface RecordedTrajectory {
  readonly runId: string;
  readonly taskKind: string;
  readonly succeeded: boolean;
  readonly costUsd: number;
  readonly steps: readonly TrajectoryStep[];
}

export interface PlaybookStep {
  readonly tool: string;
  readonly argPattern: string;
}

export interface CrystallizedPlaybook {
  readonly id: string;
  readonly taskKind: string;
  readonly steps: readonly PlaybookStep[];
  readonly supportCount: number;
  readonly successRate: number;
  readonly estimatedSavedUsdPerRun: number;
  readonly preconditions: readonly string[];
  readonly postconditions: readonly string[];
}

export interface DriftCheckInput {
  readonly taskKind: string;
  readonly satisfiedPreconditions: readonly string[];
  readonly recentFailureStreak: number;
}

export interface DriftCheckResult {
  readonly action: "execute_playbook" | "fallback_to_llm";
  readonly driftDetected: boolean;
  readonly reason: string;
  readonly matchedPlaybookId: string | null;
}

interface TrajectoryBucket {
  readonly taskKind: string;
  readonly steps: readonly PlaybookStep[];
  total: number;
  wins: number;
  costSum: number;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

function canonicalSignature(taskKind: string, steps: readonly TrajectoryStep[]): string {
  const stepKey = steps.map((s) => `${s.tool}:${s.argPattern}`).join("->");
  return `${taskKind.trim().toLowerCase()}||${stepKey}`;
}

function defaultPreconditions(taskKind: string): readonly string[] {
  return ["clean_worktree", `task_kind:${taskKind.trim().toLowerCase()}`, "gates_green"];
}

function defaultPostconditions(steps: readonly PlaybookStep[]): readonly string[] {
  const hasTest = steps.some((s) => /test|check|lint|verify/i.test(`${s.tool} ${s.argPattern}`));
  return hasTest
    ? ["all_steps_exit_zero", "verification_passed"]
    : ["all_steps_exit_zero", "diff_non_empty"];
}

function groupTrajectories(
  trajectories: readonly RecordedTrajectory[],
): Map<string, TrajectoryBucket> {
  const buckets = new Map<string, TrajectoryBucket>();
  for (const traj of trajectories) {
    if (traj.steps.length === 0) continue;
    const key = canonicalSignature(traj.taskKind, traj.steps);
    const prev = buckets.get(key);
    if (prev) {
      prev.total += 1;
      if (traj.succeeded) prev.wins += 1;
      prev.costSum += traj.costUsd;
    } else {
      buckets.set(key, {
        taskKind: traj.taskKind.trim(),
        steps: traj.steps.map((s) => ({ tool: s.tool, argPattern: s.argPattern })),
        total: 1,
        wins: traj.succeeded ? 1 : 0,
        costSum: traj.costUsd,
      });
    }
  }
  return buckets;
}

/**
 * Compiles recurring high-reliability trajectories into 0-token deterministic playbooks.
 * Fails closed: never crystallizes low-support or flaky trajectories.
 */
export function crystallizePlaybooks(
  trajectories: readonly RecordedTrajectory[],
  minSupport = 3,
  minSuccessRate = 0.9,
): readonly CrystallizedPlaybook[] {
  const buckets = groupTrajectories(trajectories);
  const out: CrystallizedPlaybook[] = [];
  let seq = 1;
  for (const b of buckets.values()) {
    const rate = b.wins / b.total;
    if (b.total < minSupport || rate < minSuccessRate) continue;
    out.push({
      id: `pb-${slugify(b.taskKind)}-${seq++}`,
      taskKind: b.taskKind,
      steps: b.steps,
      supportCount: b.total,
      successRate: Number(rate.toFixed(4)),
      estimatedSavedUsdPerRun: Number((b.costSum / b.total).toFixed(4)),
      preconditions: defaultPreconditions(b.taskKind),
      postconditions: defaultPostconditions(b.steps),
    });
  }
  return out.sort(
    (a, b) =>
      b.estimatedSavedUsdPerRun * b.supportCount - a.estimatedSavedUsdPerRun * a.supportCount,
  );
}

/**
 * Advise-Execute-Verify drift gate (arXiv:2612.23805).
 * Allows 0-token symbolic execution ONLY when taskKind matches, all preconditions hold, and no
 * recent failure streak indicates environment drift; otherwise falls back to the LLM agent.
 */
export function evaluatePlaybookDrift(
  playbook: CrystallizedPlaybook,
  input: DriftCheckInput,
): DriftCheckResult {
  if (input.taskKind.trim().toLowerCase() !== playbook.taskKind.trim().toLowerCase()) {
    return {
      action: "fallback_to_llm",
      driftDetected: true,
      reason: `Task kind mismatch: expected "${playbook.taskKind}", got "${input.taskKind}"`,
      matchedPlaybookId: null,
    };
  }
  if (input.recentFailureStreak > 0) {
    return {
      action: "fallback_to_llm",
      driftDetected: true,
      reason: `Environment drift suspected (${input.recentFailureStreak} consecutive playbook failure(s))`,
      matchedPlaybookId: playbook.id,
    };
  }
  const held = new Set(input.satisfiedPreconditions);
  const missing = playbook.preconditions.filter((p) => !held.has(p));
  if (missing.length > 0) {
    return {
      action: "fallback_to_llm",
      driftDetected: true,
      reason: `Unsatisfied preconditions: ${missing.join(", ")}`,
      matchedPlaybookId: playbook.id,
    };
  }
  return {
    action: "execute_playbook",
    driftDetected: false,
    reason: `Preconditions verified (${playbook.steps.length} deterministic step(s), saves ~$${playbook.estimatedSavedUsdPerRun.toFixed(2)}/run)`,
    matchedPlaybookId: playbook.id,
  };
}

/** Emits a deterministic TypeScript manifest module for a crystallized workflow playbook. */
export function compilePlaybookToTypeScript(playbook: CrystallizedPlaybook): string {
  const stepsJson = JSON.stringify(playbook.steps, null, 2);
  const preJson = JSON.stringify(playbook.preconditions);
  const postJson = JSON.stringify(playbook.postconditions);
  return [
    `// Auto-crystallized deterministic playbook (${playbook.id}) — 0 LLM tokens when preconditions hold.`,
    `export const PLAYBOOK = {`,
    `  id: ${JSON.stringify(playbook.id)},`,
    `  taskKind: ${JSON.stringify(playbook.taskKind)},`,
    `  preconditions: ${preJson},`,
    `  postconditions: ${postJson},`,
    `  steps: ${stepsJson},`,
    `} as const;`,
  ].join("\n");
}
