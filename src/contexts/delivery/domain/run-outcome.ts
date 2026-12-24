/**
 * What a finished run achieved, named from what GitHub showed rather than from how far the stages
 * got. "Complete" used to mean the stages ran; a run whose PR was never merged, or whose model
 * account was refused, looked the same as a run that shipped (#9205 retro).
 */
import type { PipelineState } from "./pipeline-types";

export type RunOutcome =
  /** The merge stage merged the PR and GitHub then showed it merged. */
  | "merged"
  /** The run waits for a person: an approval or its budget, or the merge rule once a PR is open. */
  | "waiting_for_person"
  /** The PR is open but the run stopped before it merged (for example, the steward gave up). */
  | "pr_open"
  /** The stages finished and nothing needed merging (a run without a merge stage). */
  | "finished_without_merge"
  /** The model account, a rate limit or the network stopped the run, not the change. */
  | "infra_blocked"
  /** The run stopped before it opened a PR. */
  | "failed";

const INFRA_FAILURES = new Set(["auth", "usage_limit", "transient", "timeout"]);

export function classifyRunOutcome(final: PipelineState): RunOutcome {
  if (final.mergeConfirmed) return "merged";
  if (final.status === "waiting_approval") return "waiting_for_person";
  if (final.status === "complete") return final.prUrl ? "pr_open" : "finished_without_merge";
  if (final.agentFailure && INFRA_FAILURES.has(final.agentFailure)) return "infra_blocked";
  return final.prUrl ? "pr_open" : "failed";
}

const WORDS: Record<RunOutcome, string> = {
  merged: "merged (GitHub shows the PR merged)",
  waiting_for_person: "the PR waits for a person",
  pr_open: "the PR is open, not merged",
  finished_without_merge: "finished; this template does not merge",
  infra_blocked: "blocked by the model account or the network, not by the change",
  failed: "failed before a PR was opened",
};

export function describeRunOutcome(final: PipelineState): string {
  const outcome = classifyRunOutcome(final);
  const pr = final.prUrl ? ` (${final.prUrl})` : "";
  // A run can also wait before it has a PR, for example when its budget is spent.
  const early = outcome === "waiting_for_person" && !final.prUrl;
  return `Run outcome: ${early ? "the run waits for a person; no PR yet" : WORDS[outcome]}${pr}`;
}
