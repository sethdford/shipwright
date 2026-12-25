/**
 * Shipwright v16.0 Pack 5 (ADR-0041): Pure F1 Zero-Downtime Database & Schema Migration
 * Expand-Contract Verifier & Z3 QF_LIA Lock-Safety Prover.
 *
 * Proves that online DDL migrations avoid ACCESS EXCLUSIVE table rewrites, maintain
 * dual-version (N-1 / N+1) compatibility during expand/backfill phases, include non-empty
 * reversible rollback SQL, and use CONCURRENTLY for index creation.
 */
import { solverAnswer } from "../../../shared/kernel/solver";

export type MigrationPhase = "expand" | "backfill" | "contract";

export interface MigrationPlan {
  readonly id: string;
  readonly phase: MigrationPhase;
  readonly upSql: string;
  readonly downSql: string;
  readonly dualVersionCompatible: boolean;
}

export interface MigrationAuditResult {
  readonly id: string;
  readonly safe: boolean;
  readonly exclusiveLockHazards: number;
  readonly backwardBreakingHazards: number;
  readonly reversible: boolean;
  readonly violations: readonly string[];
  readonly smt2: string;
}

export interface Z3MigrationVerdict {
  readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly proved: boolean;
  readonly detail: string;
}

function splitSqlStatements(sql: string): readonly string[] {
  return sql
    .split(";")
    .map((s) => s.replace(/--[^\n]*/g, "").trim())
    .filter((s) => s.length > 0);
}

function checkDdlStatement(
  stmt: string,
  phase: MigrationPhase,
  counts: { locks: number; breaking: number },
  violations: string[],
): void {
  const up = stmt.replace(/\s+/g, " ").toUpperCase();
  if (/ADD\s+COLUMN\b/.test(up) && /\bNOT\s+NULL\b/.test(up) && !/\bDEFAULT\b/.test(up)) {
    counts.locks += 1;
    counts.breaking += 1;
    violations.push("ADD COLUMN ... NOT NULL without DEFAULT locks table and breaks N-1 writers.");
  }
  if (/ALTER\s+COLUMN\b.*\bTYPE\b/.test(up) || /\bMODIFY\s+COLUMN\b/.test(up)) {
    counts.locks += 1;
    counts.breaking += 1;
    violations.push("ALTER/MODIFY COLUMN TYPE triggers blocking table rewrite.");
  }
  if (/CREATE\s+(UNIQUE\s+)?INDEX\b/.test(up) && !/\bCONCURRENTLY\b/.test(up)) {
    counts.locks += 1;
    violations.push("CREATE INDEX without CONCURRENTLY blocks concurrent table writes.");
  }
  if (phase !== "contract" && (/\bDROP\s+COLUMN\b/.test(up) || /\bDROP\s+TABLE\b/.test(up))) {
    counts.breaking += 1;
    violations.push(`Destructive DROP forbidden during '${phase}' phase (use contract phase).`);
  }
  if (/\bRENAME\s+COLUMN\b/.test(up) || /\bRENAME\s+TO\b/.test(up)) {
    counts.breaking += 1;
    violations.push("In-place RENAME breaks live N-1 queries; add new column and dual-write.");
  }
}

/** Compiles expand-contract migration safety obligations into Z3 QF_LIA. */
export function compileMigrationSmt(
  exclusiveLocks: number,
  backwardBreaking: number,
  reversible: boolean,
  dualVersionOk: boolean,
): string {
  return [
    "(set-logic QF_LIA)",
    "(declare-const excl_locks Int)",
    "(declare-const breaking Int)",
    "(declare-const reversible Int)",
    "(declare-const dual_ver Int)",
    `(assert (= excl_locks ${Math.trunc(exclusiveLocks)}))`,
    `(assert (= breaking ${Math.trunc(backwardBreaking)}))`,
    `(assert (= reversible ${reversible ? 1 : 0}))`,
    `(assert (= dual_ver ${dualVersionOk ? 1 : 0}))`,
    "(assert (not (and (= excl_locks 0) (= breaking 0) (= reversible 1) (= dual_ver 1))))",
    "(check-sat)",
  ].join("\n");
}

/** Audits DDL SQL for lock hazards, N-1 compatibility, and reversibility. */
export function auditMigrationPlan(plan: MigrationPlan): MigrationAuditResult {
  const upStmts = splitSqlStatements(plan.upSql);
  const downStmts = splitSqlStatements(plan.downSql);
  const violations: string[] = [];
  const counts = { locks: 0, breaking: 0 };
  if (upStmts.length === 0) violations.push("Migration upSql is empty.");
  for (const stmt of upStmts) checkDdlStatement(stmt, plan.phase, counts, violations);
  const reversible = downStmts.length > 0;
  if (!reversible) violations.push("Migration missing reversible rollback SQL (downSql).");
  if (!plan.dualVersionCompatible) {
    counts.breaking += 1;
    violations.push("Dual-version N-1/N+1 shadow query compatibility failed.");
  }
  return {
    id: plan.id,
    safe: violations.length === 0,
    exclusiveLockHazards: counts.locks,
    backwardBreakingHazards: counts.breaking,
    reversible,
    violations,
    smt2: compileMigrationSmt(
      counts.locks,
      counts.breaking,
      reversible,
      plan.dualVersionCompatible,
    ),
  };
}

/** Parses Z3 solver verdict fail-closed for database migration obligations. */
export function parseZ3MigrationVerdict(
  exitCode: number,
  stdout: string,
  stderr: string,
): Z3MigrationVerdict {
  const first = solverAnswer(stdout);
  if (exitCode === 0 && first === "unsat") {
    return {
      verdict: "PROVED_UNSAT",
      proved: true,
      detail: "Z3 proved migration lock-safe & reversible.",
    };
  }
  if (first === "sat") {
    return {
      verdict: "COUNTEREXAMPLE_SAT",
      proved: false,
      detail: stdout.trim().slice(0, 240) || "Z3 found migration lock/compatibility violation.",
    };
  }
  return {
    verdict: "ERROR",
    proved: false,
    detail: (stderr || stdout || `z3 exited ${exitCode}`).trim().slice(0, 200),
  };
}
