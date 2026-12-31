/**
 * The run retro: groups the runs that did not ship by why they stopped, so one issue can name one
 * cause with every run that hit it. Pure (F1). It only proposes issues; `retro runs --file` files
 * them (application/retro-file.ts, ADR-0055).
 */
import { fnv1a } from "../../../shared/kernel/fnv";
import { STOPPED, verdictOnRun } from "../../../shared/kernel/past-runs";
import { normalizeErrorLine } from "./fingerprint";

/** The fields of a `pipeline.completed` event that the retro reads. */
export interface RetroRunEvent {
  readonly type?: string;
  readonly ts_epoch?: number;
  readonly run_id?: string;
  readonly issue?: number | string;
  readonly pr_url?: string;
  /** The GitHub Actions run that ran it, added by the pipeline workflow. */
  readonly gh_run_id?: string;
  /** The commit of the repository the run started from (the workflow's GITHUB_SHA). */
  readonly main_sha?: string;
  readonly outcome?: string;
  readonly failed_stage?: string;
  readonly reason?: string;
  readonly duration_s?: number;
  readonly cost_usd?: number;
}

export const NO_REASON = "no reason recorded";

export interface RetroRunRef {
  readonly runId: string;
  readonly issue?: number | string;
  readonly prUrl?: string;
  readonly ghRunId?: string;
  readonly mainSha?: string;
  readonly seconds?: number;
  readonly costUsd?: number;
}

export interface RetroCause {
  /** Stable across runs: the marker an issue carries so the same cause is never filed twice. */
  readonly id: string;
  readonly stage: string;
  readonly reason: string;
  readonly outcome: string;
  readonly runs: readonly RetroRunRef[];
  /** False when the run was stopped by the account or the network: there is no code to change. */
  readonly fixable: boolean;
  /** When the newest of the runs stopped. */
  readonly lastEpoch: number;
}

/**
 * The line of a run's reason that says what went wrong. Tool output often opens with noise
 * ("To https://github.com/...", a git push), so the first line that reports an error wins; a
 * repeated stage prefix ("steward: steward: no change") is dropped.
 */
export function telling(reason: string, stage: string): string {
  const lines = reason
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const line =
    lines.find((l) => /\b(?:error|rejected|fatal|failed|denied)\b/i.test(l)) ?? lines[0] ?? "";
  const prefix = `${stage}: `;
  return line.toLowerCase().startsWith(prefix) ? line.slice(prefix.length) : line;
}

const retroKey = (stage: string, reason: string) => `${stage}: ${normalizeErrorLine(reason)}`;

/** False for a run that shipped, waits on purpose, or stopped nowhere (its PR is open, no merge stage). */
export const stoppedByFault = (e: RetroRunEvent): boolean =>
  verdictOnRun({ ...e, outcome: e.outcome ?? "failed" }) === "failed";

const runRef = (e: RetroRunEvent): RetroRunRef => ({
  runId: e.run_id ?? "?",
  issue: e.issue,
  prUrl: e.pr_url,
  ghRunId: e.gh_run_id,
  mainSha: e.main_sha,
  seconds: e.duration_s,
  costUsd: e.cost_usd,
});

/**
 * `withStopped` adds the runs that were cancelled or timed out on GitHub. Nobody knows what those were
 * doing, so they are something for a person to look at and never an issue.
 */
export function findRetroCauses(
  events: readonly RetroRunEvent[],
  sinceEpoch: number,
  withStopped = false,
): RetroCause[] {
  const byKey = new Map<string, RetroCause>();
  for (const e of events) {
    const at = e.ts_epoch ?? 0;
    const cut = withStopped && e.type === STOPPED;
    if ((e.type !== "pipeline.completed" && !cut) || at < sinceEpoch || !stoppedByFault(e))
      continue;
    const outcome = cut ? "stopped" : (e.outcome ?? "failed");
    const stage = e.failed_stage || "unknown";
    const reason = telling(e.reason || NO_REASON, stage);
    const key = retroKey(stage, reason);
    const seen = byKey.get(key);
    const first = {
      id: fnv1a(key),
      stage,
      reason,
      outcome,
      fixable: !cut && outcome !== "infra_blocked",
    };
    byKey.set(key, {
      ...(seen ?? first),
      runs: [...(seen?.runs ?? []), runRef(e)],
      lastEpoch: Math.max(seen?.lastEpoch ?? 0, at),
    });
  }
  return [...byKey.values()].sort((a, b) => b.runs.length - a.runs.length);
}

export const retroMarker = (id: string) => `<!-- shipwright-retro: ${id} -->`;

/** The cause that a filed issue is about and the issues whose runs it stopped, or null for any other text. */
export function retroIssueFacts(
  body: string,
): { readonly id: string; readonly issues: readonly number[] } | null {
  const id = /^<!-- shipwright-retro: ([0-9a-z]{1,32}) -->/.exec(body)?.[1];
  if (!id) return null;
  // The reason above the list is text of the run, so only what follows the list's heading counts.
  const list = body.slice(body.lastIndexOf("\nRuns:\n"));
  const found = [...list.matchAll(/^- run `[^`]*` on #([1-9]\d{0,8})\b/gm)].map((m) =>
    Number(m[1]),
  );
  return { id, issues: [...new Set(found)] };
}

/** The issue a fixable cause would become. Run text is quoted, never used as instructions. */
export function renderRetroIssue(cause: RetroCause): { title: string; body: string } {
  const short = cause.reason.length > 80 ? `${cause.reason.slice(0, 77)}...` : cause.reason;
  const runs = cause.runs.map((r) => {
    const issue = r.issue === undefined ? "" : ` on #${r.issue}`;
    const pr = r.prUrl ? ` (${r.prUrl})` : "";
    // Only digits: the id goes into a link, and the event log is not trusted text.
    const log = /^\d+$/.test(r.ghRunId ?? "") ? `, log: Actions run ${r.ghRunId}` : "";
    const sha = /^[0-9a-f]{40}$/.test(r.mainSha ?? "") ? `, on ${r.mainSha?.slice(0, 12)}` : "";
    return `- run \`${r.runId}\`${issue}${pr}${log}${sha}`;
  });
  const body = [
    retroMarker(cause.id),
    `Found by \`shipwright retro runs\`: ${cause.runs.length} run(s) stopped at the \`${cause.stage}\` stage for the same reason (outcome: ${cause.outcome}).`,
    "",
    "Reason, as the run printed it:",
    "```text",
    cause.reason,
    "```",
    "",
    "Runs:",
    ...runs,
    "",
    "A run may have started before a fix that has since merged. First check whether `git log <commit>..origin/main` holds a change that removes this cause; if one does, say so and stop.",
    "",
    "## Acceptance criteria",
    `1. A run that meets this situation no longer stops at \`${cause.stage}\` with this reason, or stops with a reason that says what a person must do.`,
    "2. A test reproduces the situation and fails before the fix.",
  ].join("\n");
  return { title: `retro: ${cause.stage} stops runs: ${short}`, body };
}

export function renderRetroRuns(
  causes: readonly RetroCause[],
  hours: number,
  filing = false,
): string {
  if (causes.length === 0) return `No run stopped without shipping in the last ${hours} h.`;
  const lines = [`Runs that did not ship in the last ${hours} h, by cause:`];
  for (const c of causes) {
    const what = c.fixable ? "a fixable cause" : "not a code problem (account or network)";
    lines.push(`  ${c.runs.length}x  ${c.stage}: ${c.reason}`);
    lines.push(`       ${what}; marker ${c.id}`);
  }
  if (!filing)
    lines.push("Dry run: nothing was filed. Add --file to file an issue for each fixable cause.");
  return lines.join("\n");
}
