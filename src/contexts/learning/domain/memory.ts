/** Pure F1 domain types and state transitions for `shipwright memory`. */

export interface ProjectPatterns {
  readonly project: {
    readonly type: string;
    readonly framework: string;
    readonly test_runner: string;
    readonly language: string;
  };
  readonly conventions: {
    readonly import_style: string;
  };
  readonly custom?: Readonly<Record<string, string>>;
}

export interface FailureMemoryEntry {
  readonly pattern: string;
  readonly stage: string;
  readonly category: string;
  readonly fix?: string;
  readonly seen_count: number;
  readonly last_seen: string;
  readonly times_fix_applied: number;
  readonly times_fix_resolved: number;
  readonly fix_effectiveness_rate: number;
  readonly weight: number;
  readonly timestamp: number;
}

export interface MemoryDecision {
  readonly type: string;
  readonly summary: string;
  readonly ts: string;
  readonly weight: number;
  readonly timestamp: number;
}

export interface RepoMemorySnapshot {
  readonly repo_hash: string;
  readonly repo_name: string;
  readonly updated_at: string;
  readonly patterns: ProjectPatterns | null;
  readonly failures: readonly FailureMemoryEntry[];
  readonly decisions: readonly MemoryDecision[];
  readonly metrics: Readonly<Record<string, string>>;
  readonly review_findings: readonly string[];
  readonly test_summary: string;
}

export interface GlobalMemorySnapshot {
  readonly common_patterns: readonly FailureMemoryEntry[];
}

const IMPORTED_PARTS = ["patterns", "failures", "decisions", "metrics"];

/** True for an object that has a part `memory import` reads; the part may be null or empty. */
export function isMemoryExport(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return IMPORTED_PARTS.some((part) => Object.hasOwn(value, part));
}

export function emptyRepoMemory(repoHash: string, repoName: string): RepoMemorySnapshot {
  return {
    repo_hash: repoHash,
    repo_name: repoName,
    updated_at: "",
    patterns: null,
    failures: [],
    decisions: [],
    metrics: {},
    review_findings: [],
    test_summary: "",
  };
}

export interface IncomingFailure {
  readonly pattern: string;
  readonly stage: string;
  readonly category?: string;
  readonly fix?: string;
}

export function upsertFailureEntry(
  existing: readonly FailureMemoryEntry[],
  incoming: IncomingFailure,
  nowIso: string,
  nowEpochSec: number,
): FailureMemoryEntry[] {
  const key = incoming.pattern.trim();
  if (!key) return [...existing];
  const out = [...existing];
  const idx = out.findIndex((f) => f.pattern.toLowerCase() === key.toLowerCase());
  if (idx >= 0) {
    const prev = out[idx] as FailureMemoryEntry;
    out[idx] = {
      ...prev,
      seen_count: prev.seen_count + 1,
      last_seen: nowIso,
      timestamp: nowEpochSec,
      ...(incoming.fix ? { fix: incoming.fix } : {}),
    };
    return out;
  }
  out.push({
    pattern: key,
    stage: incoming.stage,
    category: incoming.category ?? incoming.stage,
    ...(incoming.fix ? { fix: incoming.fix } : {}),
    seen_count: 1,
    last_seen: nowIso,
    times_fix_applied: 0,
    times_fix_resolved: 0,
    fix_effectiveness_rate: 0,
    weight: 1,
    timestamp: nowEpochSec,
  });
  return out;
}

export function recordFixOutcome(
  existing: readonly FailureMemoryEntry[],
  pattern: string,
  applied: boolean,
  resolved: boolean,
  nowIso: string,
  nowEpochSec: number,
): FailureMemoryEntry[] {
  const out = [...existing];
  let idx = out.findIndex((f) => f.pattern.toLowerCase().includes(pattern.toLowerCase()));
  if (idx < 0) {
    out.push({
      pattern,
      stage: "build",
      category: "general",
      seen_count: 1,
      last_seen: nowIso,
      times_fix_applied: 0,
      times_fix_resolved: 0,
      fix_effectiveness_rate: 0,
      weight: 1,
      timestamp: nowEpochSec,
    });
    idx = out.length - 1;
  }
  const prev = out[idx] as FailureMemoryEntry;
  const timesApplied = prev.times_fix_applied + (applied ? 1 : 0);
  const timesResolved = prev.times_fix_resolved + (resolved ? 1 : 0);
  const rate = timesApplied > 0 ? Math.round((timesResolved / timesApplied) * 100) : 0;
  out[idx] = {
    ...prev,
    times_fix_applied: timesApplied,
    times_fix_resolved: timesResolved,
    fix_effectiveness_rate: rate,
    last_seen: nowIso,
    timestamp: nowEpochSec,
  };
  return out;
}

export function promoteGlobalPatterns(
  failures: readonly FailureMemoryEntry[],
  globalMem: GlobalMemorySnapshot,
  minSeen = 3,
): GlobalMemorySnapshot {
  const map = new Map<string, FailureMemoryEntry>();
  for (const g of globalMem.common_patterns) map.set(g.pattern.toLowerCase(), g);
  for (const f of failures) {
    if (f.seen_count >= minSeen) map.set(f.pattern.toLowerCase(), f);
  }
  return { common_patterns: [...map.values()].sort((a, b) => b.seen_count - a.seen_count) };
}

export function decayMemoryEntries(
  snap: RepoMemorySnapshot,
  daysThreshold: number,
  nowEpochSec: number,
): RepoMemorySnapshot {
  const cutoff = nowEpochSec - daysThreshold * 86_400;
  const decayWeight = (w: number, ts: number) =>
    ts < cutoff ? Math.max(0.1, Number((w * 0.5).toFixed(3))) : w;
  return {
    ...snap,
    failures: snap.failures.map((f) => ({ ...f, weight: decayWeight(f.weight, f.timestamp) })),
    decisions: snap.decisions.map((d) => ({ ...d, weight: decayWeight(d.weight, d.timestamp) })),
  };
}
