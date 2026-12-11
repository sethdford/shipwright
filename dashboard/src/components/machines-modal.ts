// Machine management and join-link dialogs.

import * as api from "../core/api";
import { store } from "../core/state";
import { isViewActive } from "../core/router";
import type { MachineHealth } from "../types/api";
import { closeDialog, openDialog } from "./ui/dialog";
import { toast } from "./ui/toast";

let removeMachineTarget: string | null = null;
let workerUpdateTimer: ReturnType<typeof setTimeout> | null = null;

function bindClick(id: string, handler: () => void): void {
  const el = document.getElementById(id);
  if (el) el.addEventListener("click", handler);
}

function getVal(id: string): string {
  return (document.getElementById(id) as HTMLInputElement)?.value || "";
}

function setVal(id: string, value: string): void {
  const el = document.getElementById(id) as HTMLInputElement;
  if (el) el.value = value;
}

export function setupMachinesModals(): void {
  bindClick("btn-add-machine", openAddMachineModal);
  bindClick("btn-join-link", openJoinLinkModal);
  bindClick("machine-modal-submit", submitAddMachine);
  bindClick("join-modal-generate", generateJoinLink);
  bindClick("join-copy-btn", copyJoinCommand);
  bindClick("remove-modal-confirm", executeRemoveMachine);
}

function openAddMachineModal(): void {
  setVal("machine-name", "");
  setVal("machine-host", "");
  setVal("machine-ssh-user", "");
  setVal("machine-path", "");
  setVal("machine-workers", "4");
  setVal("machine-role", "worker");
  const err = document.getElementById("machine-modal-error");
  if (err) err.style.display = "none";
  openDialog("add-machine-modal");
}

function submitAddMachine(): void {
  const name = getVal("machine-name").trim();
  const host = getVal("machine-host").trim();
  const sshUser = getVal("machine-ssh-user").trim();
  const swPath = getVal("machine-path").trim();
  const maxWorkers = parseInt(getVal("machine-workers"), 10) || 4;
  const role = getVal("machine-role");
  const errEl = document.getElementById("machine-modal-error");

  if (!name || !host) {
    if (errEl) {
      errEl.textContent = "Name and host are required";
      errEl.style.display = "";
    }
    return;
  }

  const body: Record<string, unknown> = {
    name,
    host,
    role,
    max_workers: maxWorkers,
  };
  if (sshUser) body.ssh_user = sshUser;
  if (swPath) body.shipwright_path = swPath;

  api
    .addMachine(body)
    .then(() => {
      closeDialog("add-machine-modal");
      refreshMachines();
    })
    .catch((err) => {
      if (errEl) {
        errEl.textContent = err.message || "Failed to register machine";
        errEl.style.display = "";
      }
    });
}

export function updateWorkerCount(name: string, value: string): void {
  if (workerUpdateTimer) clearTimeout(workerUpdateTimer);
  workerUpdateTimer = setTimeout(() => {
    api
      .updateMachine(name, { max_workers: parseInt(value, 10) })
      .then((updated) => {
        const card = document.getElementById("machine-card-" + name);
        const countEl = card?.querySelector(".workers-count");
        if (countEl) {
          countEl.textContent =
            (updated.active_workers || 0) +
            " / " +
            (updated.max_workers || value);
        }
      })
      .catch((err) => console.error("Worker update failed:", err));
  }, 500);
}

function updateMachineHealthCard(
  card: HTMLElement,
  m: { status?: string; health?: Partial<MachineHealth> },
): void {
  const health = m.health || {};
  const healthRows = card.querySelectorAll(".machine-health-row");
  if (healthRows.length >= 3) {
    const statusEl = healthRows[0].querySelector(".health-status");
    if (statusEl) {
      statusEl.className =
        "health-status " + (health.daemon_running ? "running" : "stopped");
      statusEl.textContent = health.daemon_running ? "Running" : "Stopped";
    }
    const hbEl = healthRows[1].querySelector(".health-value");
    if (hbEl) hbEl.textContent = String(health.heartbeat_count || 0);
    const lastEl = healthRows[2].querySelector(".health-value");
    if (lastEl) lastEl.textContent = formatHbAge(health.last_heartbeat_s_ago);
  }
  const dot = card.querySelector(".presence-dot");
  if (dot) dot.className = "presence-dot " + (m.status || "offline");
}

export function machineHealthCheckAction(name: string): void {
  const card = document.getElementById("machine-card-" + name);
  const checkBtn = card?.querySelector(
    ".machine-action-btn",
  ) as HTMLButtonElement | null;
  if (checkBtn) {
    checkBtn.textContent = "Checking\u2026";
    checkBtn.disabled = true;
  }
  api
    .machineHealthCheck(name)
    .then((result) => {
      if (result.machine && card) updateMachineHealthCard(card, result.machine);
      resetCheckBtn(card);
    })
    .catch((err) => {
      console.error("Health check failed:", err);
      resetCheckBtn(card);
    });
}

function resetCheckBtn(card: HTMLElement | null): void {
  const btn = card?.querySelector(
    ".machine-action-btn",
  ) as HTMLButtonElement | null;
  if (btn) {
    btn.textContent = "Check";
    btn.disabled = false;
  }
}

function formatHbAge(age: number | undefined): string {
  if (typeof age !== "number" || age >= 9999) return "\u2014";
  if (age < 60) return age + "s ago";
  if (age < 3600) return Math.floor(age / 60) + "m ago";
  return Math.floor(age / 3600) + "h ago";
}

export function confirmMachineRemove(name: string): void {
  removeMachineTarget = name;
  const el = document.getElementById("remove-machine-name");
  if (el) el.textContent = name;
  openDialog("remove-machine-modal");
}

function executeRemoveMachine(): void {
  if (!removeMachineTarget) return;
  api
    .removeMachine(removeMachineTarget)
    .then(() => {
      closeDialog("remove-machine-modal");
      removeMachineTarget = null;
      refreshMachines();
    })
    .catch((err) => {
      closeDialog("remove-machine-modal");
      toast(
        `Could not remove ${removeMachineTarget ?? "the machine"}: ${String(err)}`,
        "error",
      );
      removeMachineTarget = null;
    });
}

function openJoinLinkModal(): void {
  setVal("join-label", "");
  setVal("join-workers", "4");
  const cmdDisplay = document.getElementById("join-command-display");
  if (cmdDisplay) cmdDisplay.style.display = "none";
  const cmdText = document.getElementById("join-command-text");
  if (cmdText) cmdText.textContent = "";
  openDialog("join-link-modal");
}

function generateJoinLink(): void {
  const label = getVal("join-label").trim();
  const maxWorkers = parseInt(getVal("join-workers"), 10) || 4;
  const btn = document.getElementById(
    "join-modal-generate",
  ) as HTMLButtonElement | null;
  if (btn) {
    btn.textContent = "Generating\u2026";
    btn.disabled = true;
  }
  api
    .generateJoinToken({ label, max_workers: maxWorkers })
    .then((data) => {
      const cmdText = document.getElementById("join-command-text");
      if (cmdText) cmdText.textContent = data.join_cmd || "";
      const tokenText = document.getElementById("join-token-text");
      if (tokenText) tokenText.textContent = data.token || "";
      const cmdDisplay = document.getElementById("join-command-display");
      if (cmdDisplay) cmdDisplay.style.display = "";
      if (btn) {
        btn.textContent = "Generate";
        btn.disabled = false;
      }
      refreshJoinTokens();
    })
    .catch((err) => {
      console.error("Generate join link failed:", err);
      if (btn) {
        btn.textContent = "Generate";
        btn.disabled = false;
      }
    });
}

function copyJoinCommand(): void {
  const text = document.getElementById("join-command-text")?.textContent;
  if (text && navigator.clipboard) {
    navigator.clipboard.writeText(text).then(() => {
      const btn = document.getElementById("join-copy-btn");
      if (btn) {
        btn.textContent = "Copied!";
        setTimeout(() => {
          btn.textContent = "Copy";
        }, 2000);
      }
    });
  }
}

function refreshMachines(): void {
  if (isViewActive("machines")) {
    api.fetchMachines().then((data) => {
      const machines = Array.isArray(data)
        ? data
        : ((data as { machines?: unknown[] }).machines ?? []);
      store.set("machinesCache", machines as never);
    });
    api
      .fetchJoinTokens()
      .then(({ tokens }) => store.set("joinTokensCache", tokens));
  }
}

function refreshJoinTokens(): void {
  api
    .fetchJoinTokens()
    .then(({ tokens }) => store.set("joinTokensCache", tokens))
    .catch(() => {});
}
