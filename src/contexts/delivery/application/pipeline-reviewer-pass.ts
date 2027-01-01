import type { AgentRunner } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { mayAskAgain } from "../domain/ask-again";
import { parseReviewVerdict } from "../domain/proof-receipt";
import { addUsage, alsoSpent, type StageFailure, type StageUsage } from "../domain/stage-usage";
import type { StageContext, StageResult } from "./pipeline-stage-intake";

const REVIEW_TIMEOUT_MS = 600_000;

export interface ReviewerPassSpec {
  /** The pipeline's own agent when left out. */
  readonly agent?: AgentRunner;
  readonly prompt: string;
  /** Where the repository's own instructions are read from: the base, so that a change cannot steer its reviewer (#8673). */
  readonly memoryRef: string;
  readonly data: string;
  readonly artifactName: string;
  readonly failPrefix: string;
  readonly model: string;
  readonly effort: "low" | "medium" | "high";
  readonly allowedTools: readonly string[];
  readonly maxTurns: number;
}

/** One reviewer's result, or why there is none: it stopped early, or it never gave a VERDICT line. */
type Asked = { readonly verdict: StageResult } | { readonly missing: StageFailure };

async function askReviewer(ctx: StageContext, spec: ReviewerPassSpec): Promise<Asked> {
  const task = await (spec.agent ?? ctx.ports.agent).runTask({
    prompt: spec.prompt,
    data: spec.data,
    cwd: ctx.repoRoot,
    memoryRef: spec.memoryRef,
    model: spec.model,
    effort: spec.effort,
    allowedTools: [...spec.allowedTools],
    maxTurns: spec.maxTurns,
    maxBudgetUsd: 2,
    timeoutMs: REVIEW_TIMEOUT_MS,
  });
  if (!task.ok) {
    const { kind, message, usage } = task.error;
    return { missing: { kind: "failed", message, usage, agentFailure: kind } };
  }
  const report = task.value.summary.trim();
  await ctx.ports.artifacts.write(
    `${ctx.repoRoot}/.claude/pipeline-artifacts/${spec.artifactName}`,
    `${report || "(the reviewer produced no report)"}\n`,
  );
  return judgeReport(report, spec.failPrefix, task.value.usage);
}

/** Fails closed: no explicit VERDICT is no approval. */
function judgeReport(report: string, failPrefix: string, usage: StageUsage): Asked {
  const verdict = parseReviewVerdict(report);
  if (!verdict.explicit) {
    const why = report ? "report had no verdict" : "empty report";
    const message = `${failPrefix}: no VERDICT line in the review (${why})`;
    return { missing: { kind: "failed", message, usage } };
  }
  if (verdict.approved) return { verdict: ok(addUsage(usage, {})) };
  const message = `${failPrefix}: ${verdict.blockingFindings.join("; ") || verdict.summary}`;
  return { verdict: err({ kind: "failed", message, usage }) };
}

/**
 * Asks for a review until a reviewer gives a verdict. When none does, the stage fails and the build is
 * not repeated: nobody said that anything is wrong with it (ADR-0059).
 */
export async function runReviewerPass(
  ctx: StageContext,
  spec: ReviewerPassSpec,
): Promise<StageResult> {
  let spent: StageUsage = {};
  for (let asked = 1; ; asked++) {
    const res = await askReviewer(ctx, spec);
    if ("verdict" in res) return alsoSpent(res.verdict, spent);
    if (!mayAskAgain(asked, res.missing.agentFailure)) {
      return alsoSpent(err({ ...res.missing, nothingToRepair: true }), spent);
    }
    spent = addUsage(spent, res.missing.usage ?? {});
    ctx.emit(`  ⚠ The review gave no verdict, so it is asked for again: ${res.missing.message}`);
  }
}
