// DOM rendering and copy formatting for the emergency brake button, status bar, and alert.

import type * as api from "../core/api";
import { issueLabel } from "../core/helpers";
import { switchTab } from "../core/router";
import type { IssueRef } from "../types/api";
import {
  type Engaged,
  getEngaged,
  holds,
  isBusy,
  plural,
  runs,
  unanswered,
  watchOtherTab,
} from "./brake-state";
import { h } from "./ui/dom";
import { clock } from "./ui/states";

export type BrakeJob = api.BrakeResult["jobs"][number];

export interface AlertSpec {
  title: string;
  items: string[];
  next: string;
  retry?: [string, () => void];
  details: string[];
}

export interface RenderActions {
  openDialog: () => void;
  retryRelease: () => void;
  release: () => void;
}

export function brakeBody(running: number | null): string {
  const what =
    running === null
      ? "pauses every process of every running run. The live feed is not current, so how many runs are running is unknown here; the result says what was paused."
      : `pauses every process of each running run (${running} now).`;
  return `This pauses daemon intake, so no new runs start, and ${what} Queued work stays in the queue. Release the brake to resume them.`;
}

export function releaseBody(e: Engaged): string {
  const list = e.issues.map(issueLabel).join(", ");
  const what = [
    e.intake ? "daemon intake" : "",
    e.issues.length
      ? `the ${runs(e.issues.length)} this brake paused (${list})`
      : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const intakeKept = e.intakeAlready
    ? " Intake was paused before the brake and stays paused."
    : "";
  const maybe = e.releaseUncertain
    ? " The last release got no answer, so some of this may already be resumed."
    : "";
  return `This resumes ${what || "nothing: the brake paused nothing that is still paused"}. Runs paused another way stay paused.${intakeKept}${maybe}`;
}

export function jobProblem(j: BrakeJob): string | null {
  if (j.refused === "not running") {
    return `${issueLabel(j.issue)}: no process was found for this run, so nothing was paused.`;
  }
  if (j.refused) {
    return `${issueLabel(j.issue)}: could not be confirmed as this run's pipeline, so nothing was paused.`;
  }
  if (j.failed.length)
    return `${issueLabel(j.issue)}: ${plural(j.failed.length, "process")} could not be paused.`;
  if (!j.signalled.length) return `${issueLabel(j.issue)}: nothing was paused.`;
  return null;
}

export const jobDetail = (j: BrakeJob): string =>
  `${issueLabel(j.issue)} pid ${j.pid}: ${j.refused ?? j.failed.map((f) => `${f.pid} ${f.error}`).join(", ")}`;

export function formatEngageSuccessToast(
  result: api.BrakeResult,
  already: IssueRef[],
  intakeAlready: boolean,
  nowHeld: boolean,
): string {
  const n = result.running;
  const all = n === 1 ? "the 1 running run" : `all ${n} running runs`;
  if (!nowHeld) {
    return n === 0
      ? "Emergency brake: intake was already paused and no runs were running; nothing changed."
      : `Emergency brake: intake and ${all} were already paused; nothing changed.`;
  }
  const procs = result.jobs
    .filter((j) => !already.includes(j.issue))
    .reduce((sum, j) => sum + j.signalled.length, 0);
  const kept = already.length
    ? ` ${already.map(issueLabel).join(", ")} ${already.length === 1 ? "was" : "were"} already paused and stay${already.length === 1 ? "s" : ""} paused on release.`
    : "";
  const runMsg =
    n === 0
      ? "no runs were running."
      : already.length === n
        ? `${all} ${n === 1 ? "was" : "were"} already paused and stay${n === 1 ? "s" : ""} paused on release.`
        : already.length
          ? `${n - already.length} of ${n} running runs paused (${plural(procs, "process")}).${kept}`
          : `${all} paused (${plural(procs, "process")}).`;
  return `Emergency brake engaged: intake ${intakeAlready ? "was already paused" : "paused"}; ${runMsg}`;
}

export function showAlert(spec: AlertSpec | null): void {
  const el = document.getElementById("brake-alert");
  if (!el) return;
  if (!spec) {
    el.replaceChildren();
    el.hidden = true;
    return;
  }
  const btn = (text: string, onclick: () => void, cls = "btn sm") =>
    h("button", { type: "button", class: cls, text, onclick });
  el.replaceChildren(
    h("h2", { text: spec.title }),
    h("ul", null, ...spec.items.map((text) => h("li", { text }))),
    h("p", { text: `Next: ${spec.next}` }),
    h(
      "div",
      { class: "alert-actions" },
      ...(spec.retry
        ? [btn(spec.retry[0], spec.retry[1], "btn sm danger")]
        : []),
      btn("Open Runs", () => switchTab("runs")),
      btn("Dismiss", () => showAlert(null), "btn sm ghost"),
    ),
    h(
      "details",
      null,
      h("summary", { text: "Details" }),
      h("pre", { text: spec.details.join("\n") || "None" }),
    ),
  );
  el.hidden = false;
}

function brakeButtonText(e: Engaged | null, partial: boolean) {
  const aria = !e
    ? "Emergency brake"
    : !holds(e)
      ? "Emergency brake unconfirmed. Activate to retry"
      : e.releaseUncertain
        ? "Emergency brake release unconfirmed. Activate to retry the release"
        : partial
          ? "Emergency brake partly engaged. Activate to retry"
          : "Emergency brake engaged. Activate to release";
  const long = isBusy()
    ? "Brake: waiting"
    : !e
      ? "Emergency brake"
      : e.releaseUncertain
        ? "Release unconfirmed"
        : !holds(e)
          ? "Brake unconfirmed"
          : partial
            ? "Brake incomplete"
            : "Brake engaged";
  const short = isBusy()
    ? "Waiting"
    : !e
      ? "Pause all"
      : e.releaseUncertain
        ? "Release"
        : partial
          ? "Retry"
          : "Engaged";
  return { aria, long, short };
}

function renderBrakeButton(e: Engaged | null): void {
  const btn = document.getElementById("emergency-brake");
  if (!btn) return;
  const partial = Boolean(e?.partial || e?.releaseUncertain);
  const text = brakeButtonText(e, partial);
  btn.setAttribute("aria-pressed", e ? (partial ? "mixed" : "true") : "false");
  btn.setAttribute("aria-label", text.aria);
  const long = btn.querySelector(".label-long");
  const short = btn.querySelector(".label-short");
  if (long) long.textContent = text.long;
  if (short) short.textContent = text.short;
}

function formatBrakeStatusParts(e: Engaged): string[] {
  const rel = Boolean(e.releaseUncertain);
  const intake = e.intake
    ? rel
      ? "intake may be resumed"
      : "intake paused"
    : e.intakeAlready
      ? "intake was already paused"
      : e.intakeResumed
        ? "intake resumed"
        : e.intakeUncertain
          ? "intake may be paused"
          : "intake not confirmed paused";
  const n = e.issues.length;
  const counted = rel
    ? n
      ? `${runs(n)} may be resumed`
      : ""
    : `${runs(n)} paused by it`;
  const heading = !holds(e)
    ? "unconfirmed"
    : rel
      ? "release unconfirmed"
      : e.partial
        ? "partly engaged"
        : "engaged";
  return [
    `Brake ${heading} since ${clock(new Date(e.at))}`,
    intake,
    e.uncertain
      ? n
        ? `${counted}, and more runs may be paused`
        : "runs may be paused"
      : counted,
    ...(unanswered(e)
      ? ["its last attempt got no answer: retry to confirm"]
      : []),
    ...(rel ? ["the last release got no answer: retry it to confirm"] : []),
  ];
}

function renderBrakeStateButtons(
  e: Engaged,
  actions: RenderActions,
): HTMLElement[] {
  const rel = Boolean(e.releaseUncertain);
  const releasable = holds(e) && !unanswered(e);
  const out: HTMLElement[] = [];
  if (e.partial && !rel) {
    out.push(
      h("button", {
        type: "button",
        class: "btn sm",
        text: "Retry brake…",
        onclick: actions.openDialog,
      }),
    );
  }
  if (releasable) {
    out.push(
      h("button", {
        type: "button",
        class: "btn sm",
        text: rel ? "Retry release" : "Release brake…",
        onclick: rel ? actions.retryRelease : actions.release,
      }),
    );
  }
  return out;
}

export function renderBrakeShell(actions: RenderActions): void {
  watchOtherTab();
  const e = getEngaged();
  renderBrakeButton(e);
  const el = document.getElementById("brake-state");
  if (!el) return;
  if (!e) {
    el.replaceChildren();
    el.hidden = true;
    return;
  }
  if (isBusy()) {
    el.replaceChildren(
      h("span", {
        class: "brake-state-text",
        text: "Emergency brake: waiting for the dashboard server to answer…",
      }),
    );
    el.hidden = false;
    return;
  }
  el.replaceChildren(
    h("span", {
      class: "brake-state-text",
      text: formatBrakeStatusParts(e).filter(Boolean).join(" · "),
    }),
    ...renderBrakeStateButtons(e, actions),
  );
  el.hidden = false;
}
