import type { FenceToken } from "../../../shared/kernel/durability";
import type { AgentFailureKind, AgentUsage } from "../../../shared/kernel/ports";
import { mayAskAgain } from "../domain/ask-again";
import { renderCriticRubricSection, synthesizeCriticRubric } from "../domain/critic-rubric";
import type { LoopOptions } from "../domain/loop-args";
import {
  buildProbeCriticPrompt,
  CRITIC_PROBE_TOOLS,
  decideProbeAction,
  type ProbeCriticVerdict,
  type ProbeDecision,
  parseProbeCriticVerdict,
} from "../domain/probe-critic";
import { addUsage } from "../domain/stage-usage";
import type { LoopPorts } from "../loop-ports";

// The critic reads the change, runs the tests and probes edge cases. Ten turns ran out before a
// verdict in two rounds of a real run (#9205), and a missing verdict fails closed.
const PROBE_MINUTES = 10;
const PROBE_MAX_TURNS = 30;
const PROBE_MAX_BUDGET_USD = 1.5;
const ZERO_USAGE: AgentUsage = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };

export interface ProbeCheckInput {
  readonly opts: LoopOptions;
  readonly goal: string;
  readonly repoRoot: string;
  readonly baseRef: string;
  readonly round: number;
  readonly maxRounds: number;
  readonly fence: FenceToken;
  readonly ports: LoopPorts;
  readonly emit: (line: string) => void;
}

export interface ProbeCheckOutcome {
  readonly decision: ProbeDecision;
  readonly verdict: ProbeCriticVerdict;
  readonly usage: AgentUsage;
}

function skippedOutcome(): ProbeCheckOutcome {
  return {
    decision: { action: "accept", feedback: "" },
    verdict: {
      approved: true,
      summary: "probeFork unavailable — skipped",
      defects: [],
      checksRun: [],
      challengerFindings: [],
    },
    usage: ZERO_USAGE,
  };
}

interface CriticAnswer {
  readonly raw: string;
  readonly usage: AgentUsage;
  readonly forkErr?: string;
  readonly failure?: AgentFailureKind;
}

async function runCriticInsideFork(input: ProbeCheckInput, prompt: string): Promise<CriticAnswer> {
  const { ports, opts, repoRoot, baseRef } = input;
  const fork = ports.probeFork;
  if (!fork) return { raw: "", usage: ZERO_USAGE, forkErr: "missing probeFork" };
  const forkRes = await fork.withCandidateFork(repoRoot, baseRef, async (forkDir) =>
    ports.agent.runTask({
      prompt,
      data: input.goal,
      cwd: forkDir,
      memoryRef: baseRef || undefined,
      model: opts.model,
      effort: "medium",
      allowedTools: CRITIC_PROBE_TOOLS,
      maxTurns: PROBE_MAX_TURNS,
      maxBudgetUsd: PROBE_MAX_BUDGET_USD,
      timeoutMs: PROBE_MINUTES * 60_000,
    }),
  );
  if (!forkRes.ok) return { raw: "", usage: ZERO_USAGE, forkErr: forkRes.error.message };
  const task = forkRes.value;
  return {
    raw: task.ok ? task.value.summary : `PROBE_CRITIC_ERROR: ${task.error.message}`,
    usage: task.ok ? task.value.usage : task.error.usage,
    ...(task.ok ? {} : { failure: task.error.kind }),
  };
}

/** Asks a new critic when one ends without a verdict; what they all cost counts. */
async function askForVerdict(
  input: ProbeCheckInput,
  promptFor: (askedAgain: boolean) => string,
): Promise<{ readonly verdict: ProbeCriticVerdict; readonly usage: AgentUsage }> {
  let usage = ZERO_USAGE;
  for (let asked = 1; ; asked++) {
    const run = await runCriticInsideFork(input, promptFor(asked > 1));
    usage = { ...addUsage(usage, run.usage), durationMs: usage.durationMs + run.usage.durationMs };
    const verdict = run.forkErr
      ? { ...parseProbeCriticVerdict(""), noVerdict: `probe fork error: ${run.forkErr}` }
      : parseProbeCriticVerdict(run.raw);
    if (!verdict.noVerdict || !mayAskAgain(asked, run.failure)) return { verdict, usage };
    input.emit(
      `  ⚠ The probe critic gave no verdict, so another one is asked: ${verdict.noVerdict}`,
    );
  }
}

/**
 * Runs the independent Probe-and-Resume Execution Critic inside a disposable git worktree fork
 * of the candidate working tree (preserving S0 at `baseRef` and reading project memory from
 * `baseRef` per #8673). Injects anti-gaming + Run-Ledger failure rubric and journals under `fence`.
 */
export async function runProbeAndResumeCheck(input: ProbeCheckInput): Promise<ProbeCheckOutcome> {
  const { ports, opts, repoRoot, baseRef, round, maxRounds, fence } = input;
  if (!ports.probeFork) return skippedOutcome();
  const [diffStat, failures] = await Promise.all([
    ports.git.statusShort(repoRoot),
    ports.criticRubric ? ports.criticRubric.loadRecentFailures(20).catch(() => []) : [],
  ]);
  const rubricChecks = synthesizeCriticRubric(failures);
  const { verdict, usage } = await askForVerdict(input, (askedAgain) =>
    buildProbeCriticPrompt({
      baseRef,
      testCmd: opts.testCmd,
      round,
      maxRounds,
      diffStat,
      rubricSection: renderCriticRubricSection(rubricChecks),
      minutes: PROBE_MINUTES,
      askedAgain,
    }),
  );
  const decision = decideProbeAction(verdict, round, maxRounds);
  await ports.durability.journal.append(fence, {
    type: "loop.probe_critic",
    at: new Date(ports.now()).toISOString(),
    data: {
      round,
      approved: verdict.approved,
      action: decision.action,
      defectCount: verdict.defects.length,
      rubricCheckCount: rubricChecks.length,
      costUsd: usage.costUsd,
    },
  });
  return { decision, verdict, usage };
}
