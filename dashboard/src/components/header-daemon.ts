// Daemon control bar and audio completion tone extracted from header.ts
import * as api from "../core/api";
import { store } from "../core/state";
import type { DaemonConfig } from "../types/api";
import { syncDaemonBadgeFromFleet } from "../views/factory-panels";
import { forgetIntake } from "./brake";
import { confirmDialog } from "./ui/dialog";
import { guardAction } from "./ui/guard";
import { toast } from "./ui/toast";

export function playTone(failed: boolean): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const t = ctx.currentTime;
    if (failed) {
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(200, t);
      osc.frequency.setValueAtTime(150, t + 0.2);
    } else {
      osc.frequency.setValueAtTime(523.25, t);
      osc.frequency.setValueAtTime(659.25, t + 0.1);
      osc.frequency.setValueAtTime(783.99, t + 0.2);
    }
    gain.gain.setValueAtTime(0.08, t);
    gain.gain.exponentialRampToValueAtTime(0.01, t + 0.45);
    osc.start(t);
    osc.stop(t + 0.45);
  } catch { /* Audio is optional. */ }
}

export function fetchDaemonConfig(): void {
  api
    .fetchDaemonConfig()
    .then((data) => {
      store.set("daemonConfig", data);
      updateDaemonControlBar(data);
    })
    .catch(() => {});
}

export function setupDaemonControlBar(): void {
  for (const action of ["start", "patrol"]) {
    document.getElementById(`daemon-btn-${action}`)?.addEventListener("click", () => daemonControlAction(action));
  }
  document.getElementById("daemon-btn-stop")?.addEventListener("click", async () => {
    if (!guardAction()) return;
    const ok = await confirmDialog({
      title: "Stop the daemon?",
      body: daemonStopBody(store.get("fleetState")?.pipelines?.length ?? 0),
      confirmLabel: "Stop daemon",
      cancelLabel: "Keep running",
      danger: true,
    });
    if (ok) void daemonControlAction("stop");
  });
  document.getElementById("daemon-btn-pause")?.addEventListener("click", () => {
    const badge = document.getElementById("daemon-status-badge");
    void daemonControlAction(badge?.dataset.state === "paused" ? "resume" : "pause");
  });
}

/** What stopping the daemon does: its exit handler terminates every active run (sw-daemon.sh). */
export function daemonStopBody(running: number): string {
  const runs =
    running === 0
      ? "No runs are running now; any that start before it exits are terminated too."
      : `All ${running} running run${running === 1 ? " is" : "s are"} terminated; they cannot be resumed from the dashboard.`;
  return `The daemon stops polling and exits. ${runs} Queued work stays queued. Start it again from here.`;
}

async function daemonControlAction(action: string): Promise<void> {
  if (!guardAction()) return;
  const id = action === "resume" ? "pause" : action;
  const btn = document.getElementById(`daemon-btn-${id}`) as HTMLButtonElement | null;
  if (btn) btn.disabled = true;
  try {
    await api.daemonControl(action);
    if (action === "resume") forgetIntake();
    setTimeout(fetchDaemonConfig, 1000);
  } catch (err) {
    toast(`Daemon ${action} failed: ${String(err)}`, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function updateDaemonControlBar(data: DaemonConfig): void {
  const badge = document.getElementById("daemon-status-badge");
  if (!badge) return;
  const fleet = store.get("fleetState");
  syncDaemonBadgeFromFleet({
    daemon: { running: fleet?.daemon?.running, paused: Boolean(data.paused) },
    breaker: fleet?.breaker ? { ...fleet.breaker, paused: Boolean(data.paused) } : undefined,
    usageLimit: fleet?.usageLimit,
  });
  const cfg = (data.config ?? {}) as Record<string, unknown>;
  const set = (id: string, v: unknown) => {
    const el = document.getElementById(id);
    if (el) el.textContent = v == null || v === "" ? "-" : String(v);
  };
  if (data.config) {
    set("daemon-info-workers", cfg.max_workers);
    set("daemon-info-poll", cfg.poll_interval);
    set("daemon-info-patrol", (cfg.patrol as Record<string, unknown> | undefined)?.interval);
  }
  if (data.budget) {
    const budget = data.budget as Record<string, unknown>;
    const remaining = budget.remaining ?? budget.daily_limit;
    set("daemon-info-budget", typeof remaining === "number" ? remaining.toFixed(2) : remaining);
  }
}
