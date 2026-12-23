import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DaemonEvent } from "../types/index.js";
import { config } from "./config.js";

export interface BreakerSnapshot {
  readonly state: "closed" | "open" | "half_open" | "paused";
  readonly failures: number;
  readonly window: number;
  readonly paused: boolean;
  readonly reason?: string;
}

export interface ProofReceiptArtifact {
  readonly schema?: number;
  readonly runId?: string;
  readonly issueNumber?: string;
  readonly branch?: string;
  readonly commitSha?: string;
  readonly generatedAt?: string;
  readonly sizing?: {
    readonly tier?: string;
    readonly topology?: string;
    readonly roles?: readonly string[];
    readonly attempts?: number;
  };
  readonly verification?: {
    readonly testCommand?: string;
    readonly testsPassed?: boolean;
    readonly diffAuditPassed?: boolean;
    readonly reviewApproved?: boolean;
    readonly appProofStatus?: string;
  };
  readonly digests?: {
    readonly patchSha256?: string;
    readonly testOutputSha256?: string;
    readonly receiptSha256?: string;
  };
  readonly mergeRisk?: {
    readonly probability?: number;
    readonly verdict?: string;
    readonly model?: string;
    readonly drivers?: readonly string[];
  };
  readonly dora?: {
    readonly selfHealCycles?: number;
    readonly costUsd?: number;
  };
}

let durDb: Database | null = null;

function openDurability(): Database | null {
  if (durDb) return durDb;
  try {
    if (!existsSync(config.durabilityDbFile)) return null;
    durDb = new Database(config.durabilityDbFile, { readonly: true });
    return durDb;
  } catch {
    return null;
  }
}

export function resetDurabilityReaderForTests(): void {
  try {
    durDb?.close();
  } catch {
    /* ignore */
  }
  durDb = null;
}

function rowToEvent(r: { type: string; at: string; data: string }): DaemonEvent {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(r.data) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const parsedMs = Date.parse(r.at);
  const tsEpoch =
    typeof payload.ts_epoch === "number"
      ? payload.ts_epoch
      : Number.isFinite(parsedMs)
        ? Math.floor(parsedMs / 1000)
        : Math.floor(Date.now() / 1000);
  const ev: DaemonEvent = {
    ...payload,
    ts: r.at,
    ts_epoch: tsEpoch,
    type: r.type,
  };
  if (typeof payload.issue === "number") ev.issue = payload.issue;
  else if (typeof payload.issue === "string" && /^\d+$/.test(payload.issue)) {
    ev.issue = Number(payload.issue);
  }
  return ev;
}

/** Reads `daemon:events` journal entries from SQLite `durability.db` in chronological order. */
export function readDurabilityEvents(sinceEpoch = 0, limit = 1000): DaemonEvent[] {
  const conn = openDurability();
  if (!conn) return [];
  try {
    const rows = conn
      .query(
        `SELECT type, at, data FROM journal_entries
         WHERE run_id = 'daemon:events'
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(limit) as Array<{ type: string; at: string; data: string }>;
    return rows
      .reverse()
      .map(rowToEvent)
      .filter((e) => (e.ts_epoch ?? 0) >= sinceEpoch);
  } catch {
    return [];
  }
}

/** The newest `daemon:events` entry of one of `types`, however many other events came after it. */
export function readLatestDurabilityEvent(types: readonly string[]): DaemonEvent | null {
  const conn = openDurability();
  if (!conn || types.length === 0) return null;
  try {
    const marks = types.map(() => "?").join(", ");
    const row = conn
      .query(
        `SELECT type, at, data FROM journal_entries
         WHERE run_id = 'daemon:events' AND type IN (${marks})
         ORDER BY seq DESC LIMIT 1`,
      )
      .get(...types) as { type: string; at: string; data: string } | null;
    return row ? rowToEvent(row) : null;
  } catch {
    return null;
  }
}

/** Merges legacy and durability events chronologically, deduplicating by (ts, type, issue). */
export function mergeChronologicalEvents(
  legacy: readonly DaemonEvent[],
  durable: readonly DaemonEvent[],
  maxEvents = 2000,
): DaemonEvent[] {
  const seen = new Set<string>();
  const merged: DaemonEvent[] = [];
  for (const ev of [...legacy, ...durable]) {
    const key = `${ev.ts_epoch ?? 0}:${ev.type}:${ev.issue ?? ""}:${ev.stage ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(ev);
  }
  merged.sort((a, b) => (a.ts_epoch ?? 0) - (b.ts_epoch ?? 0));
  return merged.slice(-maxEvents);
}

/** Evaluates real circuit-breaker & pause state from recent completions + pause flag. */
export function evaluateBreakerSnapshot(events: readonly DaemonEvent[]): BreakerSnapshot {
  const paused = existsSync(config.pauseFlagFile);
  let pauseReason: string | undefined;
  if (paused) {
    try {
      const raw = readFileSync(config.pauseFlagFile, "utf8").trim();
      const parsed = raw.startsWith("{") ? (JSON.parse(raw) as { reason?: string }) : null;
      pauseReason = parsed?.reason || raw || "Operator pause flag active";
    } catch {
      pauseReason = "Operator pause flag active";
    }
  }
  const completed = events.filter((e) => e.type === "pipeline.completed").slice(-8);
  const failures = completed.filter((e) => e.result === "failure" || e.result === "failed").length;
  if (paused) {
    return { state: "paused", failures, window: completed.length, paused: true, reason: pauseReason };
  }
  if (completed.length >= 5 && failures >= 5) {
    const lastTs = completed[completed.length - 1]?.ts_epoch ?? 0;
    const elapsed = Math.floor(Date.now() / 1000) - lastTs;
    const halfOpen = elapsed >= 900;
    return {
      state: halfOpen ? "half_open" : "open",
      failures,
      window: completed.length,
      paused: false,
      reason: halfOpen
        ? `${failures}/${completed.length} recent runs failed; cooldown elapsed (probe ready)`
        : `${failures}/${completed.length} recent runs failed (circuit open)`,
    };
  }
  return { state: "closed", failures, window: completed.length, paused: false };
}

/** Checks OS process liveness via signal 0 (no side effects). */
export function isPidAlive(pid: unknown): boolean {
  const n = typeof pid === "number" ? pid : Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

/** Reads 2026 frontier pipeline proof artifacts (`proof-receipt.json`, `team-plan.md`, `merge-risk.json`). */
export function readProofArtifacts(repoOrWorktree: string): {
  proofReceipt?: ProofReceiptArtifact;
  teamPlan?: string;
  mergeRisk?: Record<string, unknown>;
  securityAudit?: string;
} {
  const artDir = join(repoOrWorktree, ".claude", "pipeline-artifacts");
  const out: {
    proofReceipt?: ProofReceiptArtifact;
    teamPlan?: string;
    mergeRisk?: Record<string, unknown>;
    securityAudit?: string;
  } = {};
  const receiptPath = join(artDir, "proof-receipt.json");
  if (existsSync(receiptPath)) {
    try {
      out.proofReceipt = JSON.parse(readFileSync(receiptPath, "utf8")) as ProofReceiptArtifact;
    } catch {
      /* ignore corrupt receipt */
    }
  }
  const teamPath = join(artDir, "team-plan.md");
  if (existsSync(teamPath)) out.teamPlan = readFileSync(teamPath, "utf8");
  const riskPath = join(artDir, "merge-risk.json");
  if (existsSync(riskPath)) {
    try {
      out.mergeRisk = JSON.parse(readFileSync(riskPath, "utf8")) as Record<string, unknown>;
    } catch {
      /* ignore corrupt risk */
    }
  }
  const secPath = join(artDir, "security-audit.md");
  if (existsSync(secPath)) out.securityAudit = readFileSync(secPath, "utf8");
  return out;
}

/** Resolves a pipeline artifact (including tests, logs, proof-receipt, team-plan, merge-risk). */
export function resolveArtifactContent(
  worktreeBase: string | null,
  logsDir: string,
  issueNum: number,
  artifactType: string,
): { content: string; type: string } {
  const safeType = artifactType.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeType) return { content: "", type: "md" };
  if (safeType === "logs") {
    for (const p of [
      join(logsDir, `issue-${issueNum}.log`),
      join(logsDir, `pipeline-${issueNum}.log`),
      ...(worktreeBase ? [join(worktreeBase, ".claude", "pipeline-artifacts", "pipeline.log")] : []),
    ]) {
      if (existsSync(p)) return { content: readFileSync(p, "utf8").slice(-65536), type: "log" };
    }
    return { content: "", type: "log" };
  }
  if (!worktreeBase) return { content: "", type: "md" };
  const artDir = join(worktreeBase, ".claude", "pipeline-artifacts");
  const aliases = safeType === "tests" ? ["test-results", "tests"] : [safeType];
  for (const name of aliases) {
    for (const ext of [".json", ".md", ".log"]) {
      const fp = join(artDir, `${name}${ext}`);
      if (existsSync(fp)) return { content: readFileSync(fp, "utf8"), type: ext.slice(1) };
    }
  }
  return { content: "", type: "md" };
}

