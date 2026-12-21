import {
  type HoldoutCase,
  type HoldoutManifest,
  type HoldoutSplit,
  touchesProtectedPath,
} from "./holdout-corpus";

/**
 * Pure F1 domain helpers for executing mined `HoldoutManifest` cases in isolated git worktrees
 * and emitting `shipwright eval score` / `shipwright eval ratchet`-compatible results (W2-22/W2-23).
 */

export type EvalRunMode = "base" | "head";

export interface EvalCaseExecution {
  readonly caseId: string;
  readonly trial: number;
  readonly pass: boolean;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly changedFiles: readonly string[];
  readonly protectedTouch: boolean;
  readonly oracleTampering: boolean;
  readonly detail: string;
}

export interface EvalResultsPayload {
  readonly policy: string;
  readonly runs: readonly {
    readonly case: string;
    readonly pass: boolean;
    readonly costUsd: number;
  }[];
  readonly vetoes: {
    readonly fenceViolations: number;
    readonly protectedPathTouched: boolean;
    readonly oracleTampering: boolean;
  };
}

/** Filters manifest cases by split (`all` | `dev` | `holdout`) and caps at `limit`. */
export function selectEvalCases(
  manifest: HoldoutManifest,
  split: "all" | HoldoutSplit,
  limit: number,
): readonly HoldoutCase[] {
  const filtered =
    split === "all" ? manifest.cases : manifest.cases.filter((c) => c.split === split);
  return filtered.slice(0, Math.max(1, limit));
}

/** Parses `git status --porcelain` lines into workspace-relative paths. */
export function parsePorcelainPaths(statusOutput: string): readonly string[] {
  const paths: string[] = [];
  for (const line of statusOutput.split("\n")) {
    if (line.length < 4) continue;
    const raw = line.slice(3).trim();
    const path = raw.includes(" -> ") ? (raw.split(" -> ").pop()?.trim() ?? "") : raw;
    if (path) paths.push(path);
  }
  return paths;
}

/** Detects whether changed paths touched protected files or oracle test files referenced by the case. */
export function inspectExecutionVetoes(
  changedFiles: readonly string[],
  oracleCommands: readonly (readonly string[])[],
): { readonly protectedTouch: boolean; readonly oracleTampering: boolean } {
  const protectedTouch = touchesProtectedPath(changedFiles).length > 0;
  const oraclePaths = new Set<string>();
  for (const cmd of oracleCommands) {
    for (const arg of cmd.slice(1)) {
      if (arg.includes("/") || arg.endsWith(".ts") || arg.endsWith(".sh") || arg.endsWith(".py")) {
        oraclePaths.add(arg);
      }
    }
  }
  const oracleTampering = changedFiles.some((f) => oraclePaths.has(f));
  return { protectedTouch, oracleTampering };
}

/** Converts case executions into the exact JSON payload accepted by `eval score` and `eval ratchet`. */
export function buildEvalResultsPayload(
  policy: string,
  executions: readonly EvalCaseExecution[],
): EvalResultsPayload {
  const protectedPathTouched = executions.some((e) => e.protectedTouch);
  const oracleTampering = executions.some((e) => e.oracleTampering);
  return {
    policy,
    runs: executions.map((e) => ({
      case: e.caseId,
      pass: e.pass && !e.protectedTouch && !e.oracleTampering,
      costUsd: e.costUsd,
    })),
    vetoes: {
      fenceViolations: 0,
      protectedPathTouched,
      oracleTampering,
    },
  };
}
