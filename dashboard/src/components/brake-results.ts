// Settled-outcome aggregation and state merging for emergency brake engage and release.

import type * as api from "../core/api";
import { issueLabel } from "../core/helpers";
import type { IssueRef } from "../types/api";
import {
  type Engaged,
  ended_,
  getEngaged,
  holds,
  noAnswer,
  plainError,
  runs,
  save,
  snap,
  sync,
} from "./brake-state";
import {
  formatEngageSuccessToast,
  jobDetail,
  jobProblem,
  showAlert,
} from "./brake-ui";
import { pausedRuns } from "./modal";
import { toast } from "./ui/toast";

export type IntakeRes = PromiseSettledResult<{
  ok: boolean;
  wasPaused?: boolean;
}>;
export type BrakeRes = PromiseSettledResult<api.BrakeResult>;
export type RunRes = PromiseSettledResult<
  { ok: boolean } & Partial<api.TreeSignal>
>;

function collectEngageOutcomes(
  intake: IntakeRes,
  result: BrakeRes,
  before: Engaged | null,
) {
  const items: string[] = [];
  const details: string[] = [];
  const paused: IssueRef[] = [];
  const already: IssueRef[] = [];
  if (intake.status === "rejected") {
    items.push(
      `Intake: not confirmed paused. ${plainError(intake.reason, "brake")}`,
    );
    details.push(`intake: ${String(intake.reason)}`);
  }
  if (result.status === "rejected") {
    items.push(
      `Runs: not confirmed paused. ${plainError(result.reason, "brake")}`,
    );
    details.push(`runs: ${String(result.reason)}`);
  } else {
    for (const j of result.value.jobs) {
      const problem = jobProblem(j);
      const theirs =
        j.wasPaused && !before?.issues.includes(j.issue) && !before?.uncertain;
      if (problem) {
        items.push(problem);
        details.push(jobDetail(j));
        if (j.signalled.length) paused.push(j.issue);
      } else (theirs ? already : paused).push(j.issue);
    }
    if (result.value.jobs.length !== result.value.running) {
      items.push("The server's run list did not match its count.");
    }
  }
  return { items, details, paused, already };
}

function saveEngageState(
  intake: IntakeRes,
  result: BrakeRes,
  before: Engaged | null,
  paused: IssueRef[],
  intakeAlready: boolean,
  complete: boolean,
): void {
  const intakeOk = intake.status === "fulfilled";
  sync();
  const now = getEngaged();
  save({
    intake:
      (intakeOk && !intakeAlready) || Boolean(before?.intake && now?.intake),
    intakeAlready: intakeOk ? intakeAlready : now?.intakeAlready,
    issues: [...new Set([...(now?.issues ?? []), ...paused])],
    partial: !complete,
    releaseUncertain: false,
    uncertain:
      noAnswer(result) ||
      (Boolean(before?.uncertain) && result.status === "rejected"),
    intakeUncertain:
      noAnswer(intake) ||
      (Boolean(before?.intakeUncertain) && intake.status === "rejected"),
    at: now?.at ?? Date.now(),
  });
}

export function applyEngageOutcome(
  intake: IntakeRes,
  result: BrakeRes,
  before: Engaged | null,
  retryEngage: (seen: string) => void,
): void {
  const { items, details, paused, already } = collectEngageOutcomes(
    intake,
    result,
    before,
  );
  for (const n of [...paused, ...already]) pausedRuns.add(n);
  const intakeAlready =
    intake.status === "fulfilled" &&
    Boolean(intake.value.wasPaused) &&
    !before?.intake &&
    !before?.intakeUncertain;
  const complete = items.length === 0 && result.status === "fulfilled";
  saveEngageState(intake, result, before, paused, intakeAlready, complete);
  if (complete) {
    showAlert(null);
    toast(
      formatEngageSuccessToast(
        result.value,
        already,
        intakeAlready,
        holds(getEngaged()),
      ),
    );
    return;
  }
  const retrySeen = snap();
  showAlert({
    title: "Emergency brake incomplete",
    items,
    next: "Retry the brake. If it still fails, stop the daemon on the host: shipwright daemon stop.",
    retry: ["Retry brake", () => retryEngage(retrySeen)],
    details,
  });
}

function classifyReleaseRun(
  n: IssueRef,
  r: RunRes,
  acc: { items: string[]; details: string[]; left: IssueRef[]; ended: IssueRef[] },
): void {
  if (
    r.status === "fulfilled" &&
    (r.value.ok || (ended_(r.value.refused) && !r.value.failed?.length))
  ) {
    if (!r.value.ok) acc.ended.push(n);
    return void pausedRuns.delete(n);
  }
  if (
    r.status === "fulfilled" &&
    r.value.refused &&
    !ended_(r.value.refused) &&
    !r.value.failed?.length
  ) {
    acc.items.push(
      `${issueLabel(n)}: could no longer be confirmed as this run's pipeline. Check it in Runs.`,
    );
    acc.details.push(`${issueLabel(n)}: ${r.value.refused}`);
    return void pausedRuns.delete(n);
  }
  acc.left.push(n);
  acc.items.push(
    r.status === "rejected"
      ? `${issueLabel(n)}: not confirmed resumed. ${plainError(r.reason, "release")}`
      : `${issueLabel(n)}: not resumed.`,
  );
  acc.details.push(
    `${issueLabel(n)}: ${r.status === "rejected" ? String(r.reason) : (r.value.refused ?? JSON.stringify(r.value.failed ?? []))}`,
  );
}

function collectReleaseOutcomes(e: Engaged, intake: RunRes, results: RunRes[]) {
  const acc = {
    items: [] as string[],
    details: [] as string[],
    left: [] as IssueRef[],
    ended: [] as IssueRef[],
  };
  if (intake.status === "rejected") {
    acc.items.push(
      `Intake: not confirmed resumed. ${plainError(intake.reason, "release")}`,
    );
    acc.details.push(`intake: ${String(intake.reason)}`);
  }
  results.forEach((r, i) => { classifyReleaseRun(e.issues[i], r, acc); });
  return acc;
}

function reportReleaseResult(
  e: Engaged,
  items: string[],
  details: string[],
  ended: IssueRef[],
  retryRelease: (seen: string) => void,
): void {
  if (items.length === 0) {
    showAlert(null);
    const resumed = e.issues.length - ended.length;
    const parts = [
      e.intake ? "intake resumed" : "",
      resumed ? `${runs(resumed)} resumed` : "",
      ended.length
        ? `${ended.map(issueLabel).join(", ")} had already ended`
        : "",
    ].filter(Boolean);
    toast(
      `Emergency brake released${parts.length ? `: ${parts.join("; ")}` : ""}.`,
    );
    return;
  }
  const retrySeen = snap();
  showAlert({
    title: "Brake release incomplete",
    items,
    ...(holds(getEngaged())
      ? {
          next: "Retry the release, or resume runs one at a time from Runs.",
          retry: ["Retry release", () => retryRelease(retrySeen)] as [
            string,
            () => void,
          ],
        }
      : { next: "Check the runs listed above in Runs." }),
    details,
  });
}

export function applyReleaseOutcome(
  e: Engaged,
  intake: RunRes,
  results: RunRes[],
  retryRelease: (seen: string) => void,
): void {
  const { items, details, left, ended } = collectReleaseOutcomes(
    e,
    intake,
    results,
  );
  const intakeLeft = e.intake && intake.status === "rejected";
  const all = [intake, ...results];
  const lost =
    all.some(noAnswer) ||
    (Boolean(e.releaseUncertain) && all.some((r) => r.status === "rejected"));
  sync();
  const now = getEngaged() ?? e;
  save({
    ...now,
    intake: now.intake && (!e.intake || intakeLeft),
    intakeResumed: now.intakeResumed || (e.intake && !intakeLeft),
    issues: now.issues.filter((n) => !e.issues.includes(n) || left.includes(n)),
    uncertain: false,
    intakeUncertain: false,
    releaseUncertain: lost,
  });
  reportReleaseResult(e, items, details, ended, retryRelease);
}
