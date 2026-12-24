import type { UsageLimitHit } from "./usage-limit";

// The daemon's usage-limit pause (#119), folded from its own journal so that it survives a restart.
// Daemon-local: it is not a gate in the ADR-0007 order, and `gates check` does not see it.
export const USAGE_LIMIT_PAUSED = "daemon.usage_limit_paused";
export const USAGE_LIMIT_RESUMED = "daemon.usage_limit_resumed";
export const USAGE_LIMIT_STOPPED = "daemon.usage_limit_stopped";
export const USAGE_LIMIT_CLEARED = "daemon.usage_limit_cleared";
export const USAGE_LIMIT_EVENTS: readonly string[] = [
  USAGE_LIMIT_PAUSED,
  USAGE_LIMIT_RESUMED,
  USAGE_LIMIT_STOPPED,
  USAGE_LIMIT_CLEARED,
];

/** A weekly window is the longest Claude has; a reset read further out than this is misread. */
const LONGEST_WAIT_MS = 8 * 86_400_000;

export type UsageLimitStateName = "running" | "paused_usage_limit" | "stopped_usage_limit";

export interface UsageLimitView {
  readonly state: UsageLimitStateName;
  readonly pausedSince: string | null;
  readonly resumeAt: string | null;
  /** Pauses since an operator last cleared a stop: it is not reset by a restart or a resume. */
  readonly hitCount: number;
  readonly snippet: string | null;
}

export const USAGE_LIMIT_RUNNING: UsageLimitView = {
  state: "running",
  pausedSince: null,
  resumeAt: null,
  hitCount: 0,
  snippet: null,
};

interface Row {
  readonly type: string;
  readonly at: string;
  readonly data: Readonly<Record<string, unknown>>;
}

const textOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function step(view: UsageLimitView, { type, at, data }: Row): UsageLimitView {
  const hitCount = typeof data.hit_count === "number" ? data.hit_count : view.hitCount;
  const snippet = textOf(data.snippet) ?? view.snippet;
  if (type === USAGE_LIMIT_PAUSED) {
    const resumeAt = textOf(data.resume_at);
    return { state: "paused_usage_limit", pausedSince: at, resumeAt, hitCount, snippet };
  }
  if (type === USAGE_LIMIT_STOPPED) {
    return { state: "stopped_usage_limit", pausedSince: at, resumeAt: null, hitCount, snippet };
  }
  if (type === USAGE_LIMIT_RESUMED) return { ...USAGE_LIMIT_RUNNING, hitCount, snippet };
  if (type === USAGE_LIMIT_CLEARED) return USAGE_LIMIT_RUNNING;
  return view;
}

/** The pause as the daemon journal last left it. */
export function foldUsageLimit(rows: readonly Row[]): UsageLimitView {
  return rows.filter((r) => USAGE_LIMIT_EVENTS.includes(r.type)).reduce(step, USAGE_LIMIT_RUNNING);
}

export type UsageLimitDecision =
  | { readonly kind: "already"; readonly view: UsageLimitView }
  | { readonly kind: "pause" | "stop"; readonly view: UsageLimitView };

/** When to resume: the reset the message named, or the fallback when it named none or misread. */
export function resumeTime(hit: UsageLimitHit, nowMs: number, fallbackS: number): string {
  const named = hit.resumeAt ? Date.parse(hit.resumeAt) : Number.NaN;
  const sane = Number.isFinite(named) && named > nowMs && named - nowMs <= LONGEST_WAIT_MS;
  return new Date(sane ? named : nowMs + fallbackS * 1000).toISOString();
}

/**
 * A job stopped at a usage limit. One pause counts once, however many jobs it stops; a pause past
 * `maxResumes` becomes a stop that only an operator lifts.
 */
export function decideUsageLimit(
  view: UsageLimitView,
  hit: UsageLimitHit,
  nowMs: number,
  cfg: { readonly usageLimitMaxResumes: number; readonly usageLimitFallbackS: number },
): UsageLimitDecision {
  if (view.state !== "running") return { kind: "already", view };
  const pausedSince = new Date(nowMs).toISOString();
  const hitCount = view.hitCount + 1;
  const snippet = hit.snippet;
  if (hitCount > cfg.usageLimitMaxResumes) {
    const stopped = { state: "stopped_usage_limit", pausedSince, resumeAt: null } as const;
    return { kind: "stop", view: { ...stopped, hitCount, snippet } };
  }
  const resumeAt = resumeTime(hit, nowMs, cfg.usageLimitFallbackS);
  return {
    kind: "pause",
    view: { state: "paused_usage_limit", pausedSince, resumeAt, hitCount, snippet },
  };
}

/** True once a pause has run to its resume time. A stop never resumes by itself. */
export function resumeDue(view: UsageLimitView, nowMs: number): boolean {
  if (view.state !== "paused_usage_limit") return false;
  return view.resumeAt === null || Date.parse(view.resumeAt) <= nowMs;
}

/** The journal data for a pause or a stop. */
export function usageLimitData(view: UsageLimitView, max: number): Record<string, unknown> {
  return {
    state: view.state,
    resume_at: view.resumeAt,
    hit_count: view.hitCount,
    max_resumes: max,
    snippet: view.snippet,
  };
}

/** One line for logs, notifications and `daemon status`. */
export function describeUsageLimit(view: UsageLimitView, max: number): string | null {
  const count = `${view.hitCount}/${max}`;
  const said = view.snippet ? ` — ${view.snippet}` : "";
  if (view.state === "paused_usage_limit") {
    return `Paused at a Claude usage limit until ${view.resumeAt ?? "the fallback window ends"} (${count})${said}`;
  }
  if (view.state === "stopped_usage_limit") {
    return `Stopped at a Claude usage limit after ${count} pauses${said}. To go on: shipwright resume`;
  }
  return null;
}
