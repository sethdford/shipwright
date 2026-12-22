/**
 * Shipwright v16.0 Pack 2 (ADR-0041): Verified Data & Analytics Pipeline Engine.
 *
 * Pure F1 domain verifier for SQL/dbt/Iceberg data pipelines:
 *  - Schema evolution contract checking (blocks breaking column drops & type narrowing)
 *  - Column-level PII/PCI IFC non-interference lattice (PUBLIC < INTERNAL < PII < PCI) + Z3 QF_LIA
 *  - Row/metric invariant & Shadow-Twin distribution drift Z3 QF_LIA compiler
 */

export type DataClassification = "PUBLIC" | "INTERNAL" | "PII" | "PCI";
export type Declassifier = "none" | "hash_sha256" | "k_anonymize" | "redact" | "tokenize";

export const CLASSIFICATION_RANK: Readonly<Record<DataClassification, number>> = {
  PUBLIC: 0,
  INTERNAL: 1,
  PII: 2,
  PCI: 3,
};

export const APPROVED_DECLASSIFIERS: ReadonlySet<Declassifier> = new Set([
  "hash_sha256",
  "k_anonymize",
  "redact",
  "tokenize",
]);

export interface TableColumn {
  readonly name: string;
  readonly type: "int" | "bigint" | "numeric" | "text" | "timestamp" | "boolean";
  readonly nullable: boolean;
  readonly classification: DataClassification;
}

export interface ColumnLineageEdge {
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly sourceClass: DataClassification;
  readonly sinkTable: string;
  readonly sinkMaxClass: DataClassification;
  readonly declassifier: Declassifier;
}

export interface DataQualityMetrics {
  readonly baselineRows: number;
  readonly candidateRows: number;
  readonly revenueCents: number;
  readonly creditsCents: number;
  readonly debitsCents: number;
  readonly nullCount: number;
  readonly maxNullRateBps: number;
  readonly maxRowDriftBps: number;
}

export interface SchemaEvolutionResult {
  readonly compatible: boolean;
  readonly violations: readonly string[];
}

export interface DataIfcResult {
  readonly passed: boolean;
  readonly violations: readonly string[];
  readonly smt2: string;
}

const WIDENING_MAP: Readonly<Record<string, readonly string[]>> = {
  int: ["int", "bigint", "numeric"],
  bigint: ["bigint", "numeric"],
  numeric: ["numeric"],
  text: ["text"],
  timestamp: ["timestamp"],
  boolean: ["boolean"],
};

export function checkSchemaEvolution(
  baseline: readonly TableColumn[],
  candidate: readonly TableColumn[],
): SchemaEvolutionResult {
  const byName = new Map(candidate.map((c) => [c.name, c]));
  const violations: string[] = [];
  for (const oldCol of baseline) {
    const next = byName.get(oldCol.name);
    if (!next) {
      violations.push(`Breaking column drop: '${oldCol.name}' removed.`);
      continue;
    }
    const allowed = WIDENING_MAP[oldCol.type] ?? [oldCol.type];
    if (!allowed.includes(next.type)) {
      violations.push(`Breaking type change on '${oldCol.name}': ${oldCol.type} -> ${next.type}.`);
    }
    if (!oldCol.nullable && next.nullable) {
      violations.push(`Nullability regression on '${oldCol.name}': NOT NULL -> NULLABLE.`);
    }
  }
  return { compatible: violations.length === 0, violations };
}

/**
 * Audits column-level PII/PCI information flow and emits a Z3 QF_LIA non-interference
 * proof obligation (`unsat` => every edge respects lattice or applies an approved declassifier).
 */
export function auditColumnIfcFlow(edges: readonly ColumnLineageEdge[]): DataIfcResult {
  const violations: string[] = [];
  const clauses: string[] = ["(set-logic QF_LIA)"];
  const breachTerms: string[] = [];

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e) continue;
    const srcRank = CLASSIFICATION_RANK[e.sourceClass];
    const sinkRank = CLASSIFICATION_RANK[e.sinkMaxClass];
    const declassified = APPROVED_DECLASSIFIERS.has(e.declassifier) ? 1 : 0;
    const effRank = declassified === 1 ? 0 : srcRank;
    if (effRank > sinkRank) {
      violations.push(
        `IFC leak: ${e.sourceTable}.${e.sourceColumn} (${e.sourceClass}) -> ${e.sinkTable} (max=${e.sinkMaxClass}) without declassifier.`,
      );
    }
    clauses.push(`(declare-const eff_${i} Int)`, `(declare-const cap_${i} Int)`);
    clauses.push(`(assert (= eff_${i} ${effRank}))`, `(assert (= cap_${i} ${sinkRank}))`);
    breachTerms.push(`(> eff_${i} cap_${i})`);
  }

  clauses.push(
    breachTerms.length > 0 ? `(assert (or ${breachTerms.join(" ")}))` : "(assert false)",
    "(check-sat)",
  );
  return { passed: violations.length === 0, violations, smt2: clauses.join("\n") };
}

/**
 * Compiles row-level financial/null-rate/Shadow-Twin drift invariants to Z3 QF_LIA.
 * `unsat` => revenue >= 0, credits == debits, null rate <= cap, and Shadow-Twin row drift <= cap.
 */
export function compileDataInvariantSmt(m: DataQualityMetrics): string {
  const baseRows = Math.max(1, Math.trunc(m.baselineRows));
  const candRows = Math.max(1, Math.trunc(m.candidateRows));
  const driftBps = Math.round((Math.abs(candRows - baseRows) * 10_000) / baseRows);
  const nullBps = Math.round((Math.max(0, Math.trunc(m.nullCount)) * 10_000) / candRows);
  return [
    "(set-logic QF_LIA)",
    "(declare-const revenue Int)",
    "(declare-const credits Int)",
    "(declare-const debits Int)",
    "(declare-const null_bps Int)",
    "(declare-const drift_bps Int)",
    `(assert (= revenue ${Math.trunc(m.revenueCents)}))`,
    `(assert (= credits ${Math.trunc(m.creditsCents)}))`,
    `(assert (= debits ${Math.trunc(m.debitsCents)}))`,
    `(assert (= null_bps ${nullBps}))`,
    `(assert (= drift_bps ${driftBps}))`,
    "(assert (or",
    "  (< revenue 0)",
    "  (not (= credits debits))",
    `  (> null_bps ${Math.trunc(m.maxNullRateBps)})`,
    `  (> drift_bps ${Math.trunc(m.maxRowDriftBps)})`,
    "))",
    "(check-sat)",
  ].join("\n");
}

export function parseZ3DataVerdict(
  exitCode: number,
  stdout: string,
  stderr: string,
): { readonly proved: boolean; readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR" } {
  const hasErr = /\(error\b/i.test(stdout) || /\(error\b/i.test(stderr);
  const first = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l === "unsat" || l === "sat" || l === "unknown");
  if (exitCode === 0 && !hasErr && first === "unsat") {
    return { proved: true, verdict: "PROVED_UNSAT" };
  }
  if (exitCode === 0 && !hasErr && first === "sat") {
    return { proved: false, verdict: "COUNTEREXAMPLE_SAT" };
  }
  return { proved: false, verdict: "ERROR" };
}
