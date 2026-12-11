// Emergency brake: engage (a confirmation, Cancel focused; the incomplete alert's Retry repeats
// an engage already confirmed), the engaged state that stays in the shell until released, and
// an alert that stays until dismissed whenever the brake or its release is incomplete.

import * as api from "../core/api";
import { store } from "../core/state";
import { confirmDialog, openDialog } from "./ui/dialog";
import { actionBlockReason, guardAction } from "./ui/guard";
import { toast } from "./ui/toast";
import { onRunAction } from "./modal";
import {
  BUSY,
  BUSY_KEY,
  CHANGED,
  configureBrakeState,
  exclusive,
  follow,
  getEngaged,
  getHooks,
  holds,
  isBusy,
  KEY,
  save,
  setBusy,
  snap,
  sync,
  unanswered,
  type Hooks,
} from "./brake-state";
import {
  brakeBody,
  releaseBody,
  renderBrakeShell,
  showAlert,
} from "./brake-ui";
import {
  applyEngageOutcome,
  applyReleaseOutcome,
  type BrakeRes,
  type IntakeRes,
  type RunRes,
} from "./brake-results";

export { brakeBody } from "./brake-ui";

let dialogSeen: string | undefined;

function refuseChanged(): void {
  showAlert(null);
  toast(CHANGED, "error");
}

function render(): void {
  renderBrakeShell({
    openDialog: openBrakeDialog,
    retryRelease,
    release: () => void releaseBrake(),
  });
}

export function setupBrake(with_: Hooks): void {
  configureBrakeState(with_, render);
  sync();
  window.addEventListener("storage", (ev) => {
    if (ev.key === KEY || ev.key === BUSY_KEY || ev.key === null) follow();
  });
  document
    .getElementById("emergency-brake")
    ?.addEventListener("click", brakeClick);
  document
    .getElementById("emergency-confirm")
    ?.addEventListener("click", () => void engageBrake(dialogSeen));
  onRunAction((issue, action) => {
    sync();
    const cur = getEngaged();
    if (cur && action !== "pause" && cur.issues.includes(issue)) {
      save({ ...cur, issues: cur.issues.filter((n) => n !== issue) });
    }
  });
  render();
}

/** Intake was resumed by hand (Triage): no longer paused, and no longer this brake's to release. */
export function forgetIntake(): void {
  sync();
  const cur = getEngaged();
  if (cur?.intake || cur?.intakeAlready) {
    save({ ...cur, intake: false, intakeAlready: false, intakeResumed: true });
  }
}

export function brakeEngaged(): boolean {
  const cur = getEngaged();
  return holds(cur) && !cur.partial;
}

export function brakeBlockReason(): string | undefined {
  return actionBlockReason({ allowOffline: true });
}

function guardBrake(): boolean {
  const reason = brakeBlockReason();
  if (reason) toast(reason, "error");
  return reason === undefined;
}

export function brakeClick(): void {
  if (isBusy()) return void toast(BUSY, "error");
  sync();
  const cur = getEngaged();
  if (holds(cur) && (!cur.partial || cur.releaseUncertain)) void releaseBrake();
  else openBrakeDialog();
}

export function renderBrakeBody(): void {
  const desc = document.getElementById("brake-desc");
  const running = getHooks().isLive()
    ? (store.get("fleetState")?.pipelines?.length ?? 0)
    : null;
  if (desc) desc.textContent = brakeBody(running);
}

function openBrakeDialog(): void {
  if (!guardBrake()) return;
  if (isBusy()) return void toast(BUSY, "error");
  sync();
  dialogSeen = snap();
  renderBrakeBody();
  openDialog("emergency-modal");
}

export async function engageBrake(seen?: string): Promise<void> {
  if (!guardBrake()) return;
  if (isBusy()) return void toast(BUSY, "error");
  await exclusive(() => engage(seen));
}

async function engage(seen?: string): Promise<void> {
  sync();
  if (seen !== undefined && snap() !== seen) return refuseChanged();
  const before = getEngaged();
  showAlert(null);
  setBusy(true);
  save({
    intake: false,
    issues: [],
    at: Date.now(),
    ...before,
    partial: true,
    uncertain: true,
    intakeUncertain: true,
  });
  let settled: [IntakeRes, BrakeRes];
  try {
    settled = await Promise.allSettled([
      api.pauseIntakeForBrake(),
      api.emergencyBrake(),
    ]);
  } finally {
    setBusy(false);
  }
  setTimeout(getHooks().refresh, 500);
  applyEngageOutcome(
    settled[0],
    settled[1],
    before,
    (s) => void engageBrake(s),
  );
}

async function releaseBrake(): Promise<void> {
  sync();
  const cur = getEngaged();
  if (!holds(cur) || !guardAction()) return;
  if (isBusy()) return void toast(BUSY, "error");
  if (unanswered(cur)) {
    toast(
      "Retry the brake first: its last attempt got no answer, so what it paused is not known yet.",
      "error",
    );
    return;
  }
  const seen = snap();
  const ok = await confirmDialog({
    title: "Release the emergency brake?",
    body: releaseBody(cur),
    confirmLabel: "Release brake",
    cancelLabel: "Keep engaged",
  });
  if (ok) await release(seen);
}

function retryRelease(): void {
  void release();
}

const release = (seen?: string) => exclusive(() => releaseHeld(seen));

async function releaseHeld(seen?: string): Promise<void> {
  sync();
  if (seen !== undefined && snap() !== seen) return refuseChanged();
  const e = getEngaged();
  if (!holds(e)) return void toast("Nothing is left to release.");
  if (unanswered(e) || !guardAction()) return;
  if (isBusy()) return void toast(BUSY, "error");
  setBusy(true);
  save({ ...e, releaseUncertain: true });
  let settled: RunRes[];
  try {
    settled = await Promise.allSettled([
      e.intake ? api.daemonControl("resume") : Promise.resolve({ ok: true }),
      ...e.issues.map((n) => api.sendIntervention(n, "resume")),
    ]);
  } finally {
    setBusy(false);
  }
  const [intake, ...results] = settled;
  setTimeout(getHooks().refresh, 500);
  applyReleaseOutcome(e, intake, results, (s) => void release(s));
}
