// Dialogs for intervention, bulk actions, machines, join links and notifications.
// Every dialog is a native <dialog> (focus trap, Esc, focus return); destructive actions
// confirm in a dialog that names the target, with Cancel focused.

import * as api from "../core/api";
import { issueLabel, toIssue } from "../core/helpers";
import { store } from "../core/state";
import type { IssueRef } from "../types/api";
import { closeDialog, confirmDialog, openDialog } from "./ui/dialog";
import { guardAction } from "./ui/guard";
import { stageLabel } from "./ui/stage";
import { toast } from "./ui/toast";

export {
  confirmMachineRemove,
  machineHealthCheckAction,
  setupMachinesModals,
  updateWorkerCount,
} from "./machines-modal";
export { setupNotificationsModal } from "./notifications-modal";

let interventionTarget: IssueRef | null = null;

// Intervention Modal
export function setupInterventionModal(): void {
  const sendBtn = document.getElementById("modal-send");
  const msgEl = document.getElementById(
    "modal-message",
  ) as HTMLTextAreaElement | null;

  function closeModal() {
    closeDialog("intervention-modal");
    interventionTarget = null;
  }

  if (sendBtn) {
    sendBtn.addEventListener("click", () => {
      if (interventionTarget && msgEl?.value.trim() && guardAction()) {
        const issue = interventionTarget;
        api
          .sendIntervention(issue, "message", { message: msgEl.value.trim() })
          .then(() => toast(`Message sent to run ${issueLabel(issue)}.`))
          .catch((err) =>
            toast(`Message failed for run ${issueLabel(issue)}: ${String(err)}`, "error"),
          );
        closeModal();
      }
    });
  }
}

export function openInterventionModal(issue: IssueRef): void {
  interventionTarget = issue;
  const title = document.getElementById("modal-title");
  const msg = document.getElementById(
    "modal-message",
  ) as HTMLTextAreaElement | null;
  if (title) title.textContent = `Send a message to run ${issueLabel(issue)}`;
  if (msg) msg.value = "";
  openDialog("intervention-modal");
}

/**
 * Runs this page paused (pause, bulk pause, emergency brake) and has not resumed. The server
 * does not report paused state, so this is what the palette's Pause/Resume toggle goes by.
 */
export const pausedRuns = new Set<IssueRef>();

export type RunAction = "pause" | "resume" | "abort";
const ACTION_WORD: Record<RunAction, string> = {
  pause: "Pause",
  resume: "Resume",
  abort: "Stop",
};
const DONE_WORD: Record<RunAction, string> = {
  pause: "paused",
  resume: "resumed",
  abort: "stopped",
};
const processes = (n: number) => `${n} process${n === 1 ? "" : "es"}`;

const runListeners: Array<(issue: IssueRef, action: RunAction) => void> = [];
/** Called after a run action fully succeeded (the brake keeps its engaged list current). */
export function onRunAction(
  fn: (issue: IssueRef, action: RunAction) => void,
): void {
  runListeners.push(fn);
}

function reportRunActionFailure(
  issue: IssueRef,
  word: string,
  res: { ok: boolean } & Partial<api.TreeSignal>,
): boolean {
  const signalled = res.signalled ?? [];
  const failed = res.failed ?? [];
  if (signalled.length === 0) {
    const why =
      !res.refused || res.refused === "not running"
        ? "is not running"
        : `could not be confirmed as this run's pipeline (${res.refused})`;
    toast(`${word} did nothing: run ${issueLabel(issue)} ${why}.`, "error");
    return true;
  }
  if (failed.length > 0) {
    toast(
      `${word} incomplete for run ${issueLabel(issue)}: ${processes(failed.length)} could not be signalled.`,
      "error",
    );
    return true;
  }
  if (res.refused) {
    pausedRuns.delete(issue);
    toast(
      `Run ${issueLabel(issue)} had already ended; continued ${processes(signalled.length)} its pause left frozen. Check the host.`,
      "error",
    );
    return true;
  }
  return false;
}

function reportRunActionResult(
  issue: IssueRef,
  action: RunAction,
  res: { ok: boolean } & Partial<api.TreeSignal>,
): void {
  const word = ACTION_WORD[action];
  if (reportRunActionFailure(issue, word, res)) return;
  const signalled = res.signalled ?? [];
  if (action === "pause") pausedRuns.add(issue);
  else pausedRuns.delete(issue);
  for (const fn of runListeners) fn(issue, action);
  const killed = res.killed?.length
    ? `, ${res.killed.length} killed after the grace period`
    : "";
  if (res.untraced) {
    toast(
      `${word} incomplete for run ${issueLabel(issue)}: ${processes(signalled.length)} stopped${killed}, but processes that left the run can't be traced. Check the host.`,
      "error",
    );
    return;
  }
  const cont = res.continued?.length
    ? ` Continued ${processes(res.continued.length)} an earlier run left paused; check the host.`
    : "";
  toast(
    `Run ${issueLabel(issue)} ${DONE_WORD[action]}: ${processes(signalled.length)}${killed}.${cont}`,
  );
}

/** The one path for run interventions: gated, and reported from what the server says it signalled. */
export function sendRunAction(issue: IssueRef, action: RunAction): Promise<void> {
  if (!guardAction()) return Promise.resolve();
  return api
    .sendIntervention(issue, action)
    .then((res) => reportRunActionResult(issue, action, res))
    .catch((err) =>
      toast(
        `${ACTION_WORD[action]} failed for run ${issueLabel(issue)}: ${String(err)}`,
        "error",
      ),
    );
}

const STOP_OUTCOME =
  "Every process in the run gets a terminate signal, and anything still running a few seconds " +
  "later is killed. It cannot be resumed from the dashboard.";

/** Stop (abort) one run after a confirmation that names it. */
export async function confirmAbort(
  issue: IssueRef,
  stage?: string,
): Promise<void> {
  if (!guardAction()) return;
  const ok = await confirmDialog({
    title: `Stop run ${issueLabel(issue)}?`,
    body:
      (stage ? `The run is in the ${stageLabel(stage)} stage. ` : "") +
      STOP_OUTCOME,
    confirmLabel: "Stop run",
    cancelLabel: "Keep run",
    danger: true,
  });
  if (ok) await sendRunAction(issue, "abort");
}

// Bulk Actions
export function setupBulkActions(): void {
  document.getElementById("bulk-pause")?.addEventListener("click", () => {
    const issues = Object.keys(store.get("selectedIssues"));
    if (guardAction())
      issues.forEach((i) => void sendRunAction(toIssue(i), "pause"));
  });

  document.getElementById("bulk-resume")?.addEventListener("click", () => {
    const issues = Object.keys(store.get("selectedIssues"));
    if (guardAction())
      issues.forEach((i) => void sendRunAction(toIssue(i), "resume"));
  });

  document.getElementById("bulk-abort")?.addEventListener("click", async () => {
    const issues = Object.keys(store.get("selectedIssues"));
    if (issues.length === 0 || !guardAction()) return;
    const ok = await confirmDialog({
      title: `Stop ${issues.length} run${issues.length === 1 ? "" : "s"}?`,
      body:
        `Runs ${issues.map((i) => issueLabel(i)).join(", ")}. ${STOP_OUTCOME}`,
      confirmLabel: "Stop runs",
      cancelLabel: "Keep runs",
      danger: true,
    });
    if (!ok) return;
    issues.forEach((i) => void sendRunAction(toIssue(i), "abort"));
    store.set("selectedIssues", {});
    updateBulkToolbar();
  });
}

export function updateBulkToolbar(): void {
  const toolbar = document.getElementById("bulk-actions");
  if (!toolbar) return;
  const count = Object.keys(store.get("selectedIssues")).length;
  if (count === 0) {
    toolbar.style.display = "none";
    return;
  }
  toolbar.style.display = "";
  const countEl = document.getElementById("bulk-count");
  if (countEl) countEl.textContent = `${count} selected`;
}
