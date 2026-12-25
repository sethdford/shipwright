// Global chrome: destination tabs, connection state, breaker pill, emergency brake, theme and account menu.

import * as api from "../core/api";
import { switchTab } from "../core/router";
import { store } from "../core/state";
import type { FleetState, IssueRef } from "../types/api";
import { brakeBlockReason, brakeClick, brakeEngaged, renderBrakeBody, setupBrake } from "./brake";
import {
  bannerText,
  type ConnInputs,
  type ConnState,
  connectionShort,
  connectionState,
  connectionText,
  isConnectionLive,
  STALE_MS,
  setupConnectionStatus,
} from "./header-connection";
import { daemonStopBody, fetchDaemonConfig, playTone, setupDaemonControlBar } from "./header-daemon";
import { openRun, setupPaletteAndKeys } from "./header-keys";
import { confirmAbort, setupNotificationsModal } from "./modal";
import { setDisabled } from "./ui/button";
import { h, hydrateInitialHidden } from "./ui/dom";
import { actionBlockReason, canAct, markRoleUnavailable } from "./ui/guard";
import { GLYPHS } from "./ui/pill";
import { setupTablist } from "./ui/tabs";

export { bannerText, type ConnInputs, type ConnState, connectionShort, connectionState, connectionText, daemonStopBody, STALE_MS };

let soundEnabled = false;
let previousPipelineIds: Set<IssueRef> = new Set();

const ACTION_CONTROLS = ["emergency-brake", "daemon-btn-start", "daemon-btn-stop", "daemon-btn-pause", "daemon-btn-patrol"];
const THEMES = ["system", "dark", "light"] as const;
type Theme = (typeof THEMES)[number];

export function setupHeader(): void {
  hydrateInitialHidden();
  setupTheme();
  setupUserMenu();
  fetchUser();
  setupDaemonControlBar();
  setupBrake({ isLive: isConnectionLive, refresh: fetchDaemonConfig, changed: drawAlertBanner });
  setupNotificationsModal();
  setupConnectionStatus(syncActionControls, drawAlertBanner);
  setupPaletteAndKeys(cycleTheme);
  setupSkipLink();
  const tabs = document.getElementById("dest-tabs");
  if (tabs) setupTablist(tabs);
  fetchDaemonConfig();
  setInterval(fetchDaemonConfig, 30000);
}

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem("sw-theme");
    return (THEMES as readonly string[]).includes(saved ?? "") ? (saved as Theme) : "system";
  } catch {
    return "system";
  }
}

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  const name = document.getElementById("theme-name");
  if (name) name.textContent = theme;
  document.getElementById("theme-toggle")?.setAttribute("aria-label", `Theme: ${theme}. Activate to change`);
}

function cycleTheme(): void {
  const next = THEMES[(THEMES.indexOf(readTheme()) + 1) % THEMES.length];
  try { localStorage.setItem("sw-theme", next); } catch { /* private mode */ }
  applyTheme(next);
}

function setupTheme(): void {
  applyTheme(readTheme());
  document.getElementById("theme-toggle")?.addEventListener("click", cycleTheme);
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function applyRoleRestrictions(role: string, isAdmin?: boolean): void {
  if (!isAdmin && role !== "admin") {
    const dbg = document.getElementById("admin-debug-panel");
    if (dbg) {
      dbg.hidden = true;
      const prev = dbg.previousElementSibling as HTMLElement | null;
      if (prev?.classList.contains("section-header")) prev.hidden = true;
    }
  }
  if (role !== "viewer") return;
  const selectors = [
    "#emergency-brake", "#daemon-btn-start", "#daemon-btn-stop", "#daemon-btn-pause",
    "#daemon-btn-patrol", "#btn-add-machine", "#btn-join-link", "#btn-create-invite",
    ".pipeline-checkbox", ".bulk-actions",
  ];
  for (const sel of selectors) {
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => { el.style.display = "none"; });
  }
}

function fetchUser(): void {
  api
    .fetchMe()
    .then((user) => {
      store.set("currentUser", user);
      const name = user.username || "User";
      const role = user.role ? ` (${user.role})` : "";
      const nameEl = document.getElementById("dropdown-username");
      if (nameEl) nameEl.textContent = name + role;
      const initials = document.getElementById("avatar-initials");
      if (initials) initials.textContent = initialsFor(name);
      document.getElementById("user-avatar")?.setAttribute("aria-label", `Account: ${name}`);
      if (user.role) applyRoleRestrictions(user.role, user.isAdmin);
      syncActionControls();
    })
    .catch(() => {
      markRoleUnavailable();
      syncActionControls();
    });
}

function syncActionControls(): void {
  const reason = actionBlockReason();
  for (const id of ACTION_CONTROLS) {
    const el = document.getElementById(id);
    if (el) setDisabled(el, id === "emergency-brake" ? brakeBlockReason() : reason);
  }
}

function setupSkipLink(): void {
  document.querySelector(".skip-link")?.addEventListener("click", (e) => {
    e.preventDefault();
    document.getElementById("main")?.focus();
  });
}

function setupUserMenu(): void {
  const btn = document.getElementById("user-avatar");
  const menu = document.getElementById("user-dropdown");
  if (!btn || !menu) return;
  const setOpen = (open: boolean) => {
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(Boolean(menu.hidden));
    if (!menu.hidden) menu.querySelector<HTMLElement>("button, a")?.focus();
  });
  menu.addEventListener("click", (e) => e.stopPropagation());
  menu.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    e.stopPropagation();
    setOpen(false);
    btn.focus();
  });
  document.addEventListener("click", () => setOpen(false));
  const sound = document.getElementById("sound-toggle");
  sound?.addEventListener("click", () => {
    soundEnabled = !soundEnabled;
    sound.setAttribute("aria-pressed", String(soundEnabled));
  });
}

export function updateEmergencyBrakeVisibility(_data: FleetState): void {
  const dlg = document.getElementById("emergency-modal") as HTMLDialogElement | null;
  if (dlg?.open) renderBrakeBody();
}

export function renderCostTicker(data: FleetState): void {
  const runs = document.getElementById("count-runs");
  if (runs) {
    const n = data.pipelines?.length ?? 0;
    runs.textContent = String(n);
    runs.hidden = n === 0;
    runs.setAttribute("aria-label", `${n} active`);
  }
  const cost = data.cost;
  if (!cost) return;
  const el24 = document.getElementById("cost-24h");
  const elBudget = document.getElementById("cost-budget");
  if (el24 && cost.today_spent != null) el24.textContent = `$${cost.today_spent.toFixed(2)}`;
  if (elBudget) {
    const cap = cost.daily_budget ?? 0;
    elBudget.textContent =
      cap > 0
        ? `\u00b7 $${Math.max(0, cap - (cost.today_spent ?? 0)).toFixed(2)} of $${cap.toFixed(2)} cap left`
        : "\u00b7 no daily cap set";
  }
}

export function renderAlertBanner(_data: FleetState): void {
  api
    .fetchAlerts()
    .then(({ alerts }) => { store.set("alertsCache", alerts ?? []); drawAlertBanner(); })
    .catch(() => { store.set("alertsCache", []); drawAlertBanner(); });
}

function drawAlertBanner(): void {
  const container = document.getElementById("alert-banner");
  if (!container) return;
  const hide = () => { container.replaceChildren(); container.hidden = true; };
  const alerts = store.get("alertsCache") ?? [];
  if (store.get("alertDismissed") || alerts.length === 0) { hide(); return; }
  const alert = alerts[0];
  const tone = alert.severity === "critical" || alert.severity === "error" ? "danger" : "warn";
  const actions = h("span", { class: "alert-actions" });
  const add = (label: string, fn: () => void, cls = "btn sm") =>
    actions.append(h("button", { type: "button", class: cls, text: label, onclick: fn }));
  const acts = canAct();
  const issue = alert.issue;
  add("Review", () => (issue ? openRun(issue) : switchTab("safety")), "btn sm alert-review");
  if (issue) add("View", () => openRun(issue));
  if (acts && alert.type === "failure_spike") add(brakeEngaged() ? "Release brake…" : "Emergency brake…", brakeClick, "btn sm danger");
  if (acts && alert.type === "stuck_pipeline" && issue) add("Stop run…", () => void confirmAbort(issue), "btn sm danger");
  add("Dismiss", () => {
    store.set("alertDismissed", true);
    hide();
    setTimeout(() => store.set("alertDismissed", false), 30000);
  }, "btn sm ghost alert-dismiss");
  container.dataset.tone = tone;
  container.replaceChildren(
    h("span", { class: "glyph", "aria-hidden": "true", text: tone === "danger" ? GLYPHS.fail : GLYPHS.warn }),
    h("span", { class: "alert-message", text: alert.message || "", title: alert.message || "" }),
    actions,
  );
  container.hidden = false;
}

export function updateAmbientIndicator(_data: FleetState): void {}

export function detectCompletions(data: FleetState): void {
  const currentIds = new Set(data.pipelines?.map((p) => p.issue) || []);
  if (soundEnabled) {
    for (const prevId of previousPipelineIds) {
      if (currentIds.has(prevId)) continue;
      const ended = data.events?.find((e) => e.issue === prevId && /completed|failed/.test(String(e.type || "")));
      if (ended) playTone(String(ended.type).includes("failed"));
    }
  }
  previousPipelineIds = currentIds;
}
