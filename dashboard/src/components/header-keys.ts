// Command palette, keyboard navigation, and shortcuts dialog extracted from header.ts

import { issueLabel } from "../core/helpers";
import { createKeyHandler, SHORTCUTS } from "../core/keys";
import { DESTINATIONS, switchTab } from "../core/router";
import { store } from "../core/state";
import type { IssueRef } from "../types/api";
import { brakeClick, brakeEngaged } from "./brake";
import { buildCommands, type Palette, setupCommandPalette } from "./command-palette";
import { confirmAbort, pausedRuns, sendRunAction } from "./modal";
import { anyDialogOpen, openDialog } from "./ui/dialog";
import { h } from "./ui/dom";
import { canAct } from "./ui/guard";
import { kbd, modKey } from "./ui/kbd";
import { toast } from "./ui/toast";

const ROW_SELECTOR = "[data-row], .pipeline-row, .pipeline-card, .queue-row";
let palette: Palette | null = null;

function visibleRows(): HTMLElement[] {
  const panel = document.querySelector<HTMLElement>("[data-route]:not([hidden])");
  if (!panel) return [];
  return Array.from(panel.querySelectorAll<HTMLElement>(ROW_SELECTOR)).filter(
    (r) => r.offsetParent !== null || r.getClientRects().length > 0,
  );
}

function focusRow(row: HTMLElement): void {
  if (!row.hasAttribute("tabindex")) row.tabIndex = -1;
  row.focus();
  if (typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
}

export function openRun(issue: IssueRef): void {
  switchTab("runs");
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>(`.pipeline-row[data-issue="${issue}"]`);
    if (row) {
      row.click();
      focusRow(row);
    } else toast(`Run ${issueLabel(issue)} is not in the run list.`);
  });
}

function showShortcuts(): void {
  const list = document.getElementById("shortcut-list");
  if (list && !list.childElementCount) {
    for (const s of SHORTCUTS) {
      const keys = s.keys.map((k) => (k === "⌘" ? modKey() : k));
      list.append(h("div", { class: "shortcut" }, h("dt", null, kbd(...keys)), h("dd", { text: s.label })));
    }
  }
  openDialog("shortcuts-modal");
}

function moveRow(delta: 1 | -1): void {
  const rows = visibleRows();
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = at === -1 ? (delta === 1 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + delta));
  focusRow(rows[next]);
}

function openRow(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el?.matches(ROW_SELECTOR)) return false;
  el.click();
  return true;
}

function handleEscape(): void {
  const menu = document.getElementById("user-dropdown");
  if (menu && !menu.hidden) {
    menu.hidden = true;
    document.getElementById("user-avatar")?.setAttribute("aria-expanded", "false");
    return;
  }
  const detail = document.querySelector<HTMLElement>(".pipeline-detail-panel.open");
  if (detail) detail.querySelector<HTMLElement>(".detail-panel-close")?.click();
}

export function setupPaletteAndKeys(cycleTheme: () => void): void {
  palette = setupCommandPalette(() =>
    buildCommands({
      destinations: DESTINATIONS,
      fleet: store.get("fleetState"),
      canAct: canAct(),
      go: switchTab,
      openRun,
      isPaused: (n) => pausedRuns.has(n),
      pauseRun: (n) => void sendRunAction(n, "pause"),
      resumeRun: (n) => void sendRunAction(n, "resume"),
      stopRun: (n, stage) => void confirmAbort(n, stage),
      emergencyBrake: brakeClick,
      brakeEngaged: brakeEngaged(),
      toggleTheme: cycleTheme,
      showShortcuts,
    }),
  );
  const hint = document.getElementById("palette-kbd");
  if (hint) hint.textContent = modKey() === "Ctrl" ? "Ctrl K" : "⌘K";
  document.getElementById("open-palette")?.addEventListener("click", () => palette?.open());
  const onKey = createKeyHandler({
    togglePalette: () => palette?.toggle(),
    go: (key) => {
      const dest = DESTINATIONS.find((d) => d.key === key);
      if (dest) switchTab(dest.id);
      return Boolean(dest);
    },
    showShortcuts,
    moveRow,
    openRow,
    escape: handleEscape,
    isBlocked: anyDialogOpen,
  });
  document.addEventListener("keydown", onKey);
}
