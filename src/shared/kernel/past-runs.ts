/**
 * What earlier runs achieved, stage by stage: the evidence that `predict`, `vitals`, `model-route`,
 * `optimize` and `retro actions` judge by. A run of this machine is told by its journal; of a run on
 * GitHub only its last event is kept, and that one carries the stages in `timeline`. Pure (F1).
 */
import type { WorkspaceStore } from "./ports";
import type { RunEvent } from "./run-history";

export interface PastStage {
  readonly stage: string;
  readonly ok: boolean;
  readonly seconds: number | null;
  readonly costUsd: number | null;
  readonly model?: string;
}

export interface PastRun {
  readonly id: string;
  readonly issue?: string;
  readonly repo?: string;
  /** The run did its job: it merged, or left a pull request that only waits for a person. */
  readonly shipped: boolean;
  /** Unix seconds. */
  readonly startedAt: number;
  readonly endedAt: number;
  readonly stages: readonly PastStage[];
  readonly costUsd: number;
  readonly template?: string;
  /** How big the triage found the issue: `fast`, `standard` or `full`. */
  readonly size?: string;
  readonly topology?: string;
  readonly failedStage?: string;
  readonly reason?: string;
  /** The trial that the run was part of, and its side (ADR-0103). */
  readonly trial?: { readonly id: string; readonly arm: string };
}

/** The event of a GitHub run that was cancelled or timed out before it could say how it went. */
export const STOPPED = "pipeline.stopped";

const NOT_A_PROBLEM = new Set(["merged", "waiting_for_person", "finished_without_merge"]);
/** Somebody closed the issue: the run stopped because it was told to. */
const CLOSED_ISSUE = /^issue #\d+ is closed\b/;
/** The build found the goal already met: an answer for a person, not a fault (ADR-0094). */
const ALREADY_DONE = /^(?:build: )?already done: /;

export interface EndedRun {
  readonly outcome?: string;
  readonly result?: string;
  readonly failed_stage?: string;
  readonly reason?: string;
}

/** `neither`: the run ended without saying anything about how well runs work. */
export function verdictOnRun(e: EndedRun): "shipped" | "failed" | "neither" {
  const outcome = e.outcome ?? (e.result === "success" ? "finished_without_merge" : "failed");
  if (NOT_A_PROBLEM.has(outcome)) return "shipped";
  if (outcome === "pr_open" && !e.failed_stage) return "shipped";
  const reason = e.reason ?? "";
  if (e.failed_stage === "build" && ALREADY_DONE.test(reason)) return "neither";
  if (e.failed_stage === "intake" && CLOSED_ISSUE.test(reason)) return "neither";
  return "failed";
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | null => (typeof v === "number" && v >= 0 ? v : null);

function stageOfTimeline(raw: unknown): PastStage[] {
  if (raw === null || typeof raw !== "object") return [];
  const r = raw as Readonly<Record<string, unknown>>;
  const stage = text(r.stage);
  if (!stage) return [];
  const model = text(r.model);
  const facts = { stage, ok: r.ok !== false, seconds: num(r.seconds), costUsd: num(r.cost_usd) };
  return [{ ...facts, ...(model ? { model } : {}) }];
}

function stageOfEvent(e: RunEvent): PastStage[] {
  if (!e.stage || (e.type !== "stage.completed" && e.type !== "stage.failed")) return [];
  const model = text(e.stage_model);
  return [
    {
      stage: e.stage,
      ok: e.type === "stage.completed",
      seconds: num(e.duration_s),
      costUsd: num(e.stage_cost_usd) ?? num(e.cost_usd),
      ...(model ? { model } : {}),
    },
  ];
}

function trialOf(e: RunEvent | undefined): Pick<PastRun, "trial"> {
  const raw = e?.trial as { readonly id?: unknown; readonly arm?: unknown } | undefined;
  const [id, arm] = [text(raw?.id), text(raw?.arm)];
  return id && arm ? { trial: { id, arm } } : {};
}

const isStart = (e: RunEvent) => e.type === "pipeline.started";
/** Only on GitHub: the run ended there, and its pull request waits for a person. */
const isWaiting = (e: RunEvent) => e.type === "pipeline.waiting";
const isEnd = (e: RunEvent) =>
  e.type === "pipeline.completed" || e.type === STOPPED || isWaiting(e);

function verdictOf(own: readonly RunEvent[], end: RunEvent | undefined, replaced: boolean) {
  if (end?.type === "pipeline.completed") {
    return end.outcome === "infra_blocked" ? "neither" : verdictOnRun(end as EndedRun);
  }
  if (end && isWaiting(end)) return end.pr_url ? "shipped" : "neither";
  const waits = own.at(-1)?.type === "stage.gate_waiting";
  return end || (replaced && !waits) ? "failed" : "neither";
}

function known<T extends object>(facts: T): Partial<T> {
  return Object.fromEntries(Object.entries(facts).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function runOf(id: string, own: readonly RunEvent[], replaced: boolean): PastRun | null {
  const [start, end] = [own.find(isStart), own.findLast(isEnd)];
  const last = own.at(-1);
  const verdict = verdictOf(own, end, replaced);
  if (!last || verdict === "neither") return null;
  const timeline = Array.isArray(end?.timeline) ? end.timeline.flatMap(stageOfTimeline) : [];
  const stages = timeline.length > 0 ? timeline : own.flatMap(stageOfEvent);
  const endedAt = (end ?? last).ts_epoch;
  // A run that was resumed says what its last try took; the stages know about all of them.
  const atLeast = (said: number | undefined, of: (s: PastStage) => number | null) =>
    Math.max(
      said ?? 0,
      stages.reduce((sum, s) => sum + (of(s) ?? 0), 0),
    );
  const issue = end?.issue ?? start?.issue;
  return {
    id,
    shipped: verdict === "shipped",
    startedAt: start?.ts_epoch ?? endedAt - atLeast(end?.duration_s, (s) => s.seconds),
    endedAt,
    stages,
    costUsd: atLeast(end?.cost_usd, (s) => s.costUsd),
    ...known({
      issue: issue === undefined ? undefined : String(issue),
      repo: end?.repo ?? start?.repo,
      template: text(end?.template) ?? end?.pipeline ?? start?.pipeline,
      topology: text(end?.topology),
      size: text(end?.size),
      failedStage: text(end?.failed_stage),
      reason: text(end?.reason) ?? (end ? undefined : "stopped before it ended"),
    }),
    ...trialOf(end ?? start),
  };
}

/**
 * Every run that ended, oldest end first. A run without an end counts as failed once a later run of
 * its issue began: something killed it. One that still runs, was told to stop, or was held up by the
 * account or the network says nothing.
 */
export function pastRuns(events: readonly RunEvent[]): readonly PastRun[] {
  const byRun = new Map<string, RunEvent[]>();
  const newest = new Map<string, string>();
  const issueKey = (e: RunEvent) => `${e.repo ?? ""}#${e.issue ?? ""}`;
  for (const e of events) {
    const id = e.run_id ?? (isEnd(e) ? `${e.issue ?? "run"}@${e.ts_epoch}` : undefined);
    if (!id || !/^(?:pipeline\.|stage\.)/.test(e.type)) continue;
    byRun.set(id, [...(byRun.get(id) ?? []), e]);
    if (e.issue !== undefined && (isStart(e) || isEnd(e))) newest.set(issueKey(e), id);
  }
  return [...byRun]
    .flatMap(([id, own]) => {
      const start = own.find(isStart);
      const newer = start?.issue === undefined ? id : newest.get(issueKey(start));
      return runOf(id, own, newer !== id) ?? [];
    })
    .toSorted((a, b) => a.endedAt - b.endedAt);
}

/** Runs of one repository. One that names no repository counts for each of them. */
export const runsOfRepo = (runs: readonly PastRun[], repo: string | undefined) =>
  repo ? runs.filter((run) => !run.repo || run.repo === repo) : runs;

/** The ended runs of the repository that a command is typed in. */
export async function pastRunsHere(
  ws: Pick<WorkspaceStore, "runEvents" | "repoName">,
): Promise<readonly PastRun[]> {
  const [events, repo] = await Promise.all([ws.runEvents(), ws.repoName?.()]);
  return runsOfRepo(pastRuns(events), repo);
}

/** How long the run spent in a stage at its longest try. Null when it never got there, or nobody measured it. */
export function secondsIn(run: PastRun, stage: string): number | null {
  const took = run.stages.flatMap((s) =>
    s.stage === stage && s.seconds !== null ? [s.seconds] : [],
  );
  return took.length > 0 ? Math.max(...took) : null;
}
