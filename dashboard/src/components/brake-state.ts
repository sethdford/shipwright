// Cross-tab state, Web Locks serialization, and pure formatting helpers for the emergency brake.

import type { IssueRef } from "../types/api";
import { pausedRuns } from "./modal";
import { toast } from "./ui/toast";

export interface Hooks {
  /** Whether the live feed is current, so the dialog can state the running count. */
  isLive: () => boolean;
  /** Re-read daemon state after the brake changed intake. */
  refresh: () => void;
  /** The engaged state changed (the alert banner labels its brake action from it). */
  changed: () => void;
}

/** What this brake paused: Release resumes exactly this. */
export interface Engaged {
  intake: boolean;
  intakeAlready?: boolean;
  intakeResumed?: boolean;
  issues: IssueRef[];
  partial?: boolean;
  uncertain?: boolean;
  intakeUncertain?: boolean;
  releaseUncertain?: boolean;
  at: number;
}

export const KEY = "sw-brake";
export const BUSY_KEY = "sw-brake-busy";
export const BUSY =
  "The brake is already being applied or released; wait for its result.";
export const CHANGED =
  "The brake changed while this was open, so nothing was sent. Check it and try again.";

const LOCK = "sw-brake";
const TAB = Math.random().toString(36).slice(2);
const BUSY_MS = 90_000;

export const holds = (e: Engaged | null): e is Engaged =>
  Boolean(e && (e.intake || e.issues.length));
export const unanswered = (e: Engaged): boolean =>
  Boolean(e.uncertain || e.intakeUncertain);
export const plural = (n: number, word: string): string =>
  `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
export const runs = (n: number): string =>
  n === 0 ? "no runs" : `${n} run${n === 1 ? "" : "s"}`;
export const noAnswer = (r: PromiseSettledResult<unknown>): boolean =>
  r.status === "rejected" && r.reason instanceof TypeError;
export const ended_ = (refused?: string): boolean =>
  refused === "not running" ||
  Boolean(refused?.startsWith("no pipeline for #"));

/** A failed request in plain words; the raw error goes in the details. */
export function plainError(err: unknown, what: string): string {
  if (err instanceof TypeError) {
    return `The dashboard server did not answer the ${what}; it may have acted.`;
  }
  if (err && typeof err === "object" && "status" in err) {
    return `The dashboard server refused the ${what} (HTTP ${String(err.status)}).`;
  }
  return `The ${what} was not sent: ${err instanceof Error ? err.message : String(err)}`;
}

const locks = (): LockManager | undefined =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

let hooks: Hooks = {
  isLive: () => false,
  refresh: () => {},
  changed: () => {},
};
let onRender: () => void = () => {};
let engaged: Engaged | null = null;
let busy = false;
let expiry: ReturnType<typeof setTimeout> | undefined;
let watching = false;

export function configureBrakeState(
  nextHooks: Hooks,
  renderFn: () => void,
): void {
  hooks = nextHooks;
  onRender = renderFn;
}

export function getHooks(): Hooks {
  return hooks;
}

export function getEngaged(): Engaged | null {
  return engaged;
}

export function snap(): string {
  return JSON.stringify(engaged);
}

/** When another tab's in-flight marker expires (0 if there is none). */
export function otherTabUntil(): number {
  try {
    const m = JSON.parse(localStorage.getItem(BUSY_KEY) ?? "null") as {
      tab: string;
      until: number;
    } | null;
    return m && m.tab !== TAB && m.until > Date.now() ? m.until : 0;
  } catch {
    return 0;
  }
}

export function isBusy(): boolean {
  return busy || otherTabUntil() > 0;
}

/** Runs a brake or release only if no tab holds the lock; otherwise says to wait. */
export async function exclusive(run: () => Promise<void>): Promise<void> {
  const lm = locks();
  if (!lm) return run();
  await lm.request(LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return void toast(BUSY, "error");
    await run();
  });
}

export function watchOtherTab(): void {
  clearTimeout(expiry);
  const until = otherTabUntil();
  if (!until) return;
  expiry = setTimeout(follow, until - Date.now() + 50);
  const lm = locks();
  if (!lm || watching) return;
  watching = true;
  void lm
    .request(LOCK, { mode: "shared" }, () => setBusy(false))
    .finally(() => {
      watching = false;
      follow();
    });
}

export function setBusy(on: boolean): void {
  busy = on;
  try {
    if (on) {
      localStorage.setItem(
        BUSY_KEY,
        JSON.stringify({ tab: TAB, until: Date.now() + BUSY_MS }),
      );
    } else {
      localStorage.removeItem(BUSY_KEY);
    }
  } catch {
    // Private mode: only this tab is guarded.
  }
  onRender();
}

function load(): Engaged | null | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return undefined;
  }
  try {
    const v = JSON.parse(raw ?? "null") as Engaged | null;
    return v && Array.isArray(v.issues) ? v : null;
  } catch {
    return null;
  }
}

export function save(next: Engaged | null): void {
  const keep =
    next !== null &&
    (next.intake ||
      next.issues.length > 0 ||
      next.uncertain ||
      next.intakeUncertain);
  engaged = keep ? next : null;
  try {
    if (engaged) localStorage.setItem(KEY, JSON.stringify(engaged));
    else localStorage.removeItem(KEY);
  } catch {
    // Private mode: the engaged state lasts for this page only.
  }
  onRender();
  hooks.changed();
}

export function sync(): void {
  const v = load();
  if (v !== undefined) engaged = v;
  for (const n of engaged?.issues ?? []) pausedRuns.add(n);
}

export function follow(): void {
  const gone = engaged?.issues ?? [];
  sync();
  for (const n of gone) if (!engaged?.issues.includes(n)) pausedRuns.delete(n);
  onRender();
  hooks.changed();
}
