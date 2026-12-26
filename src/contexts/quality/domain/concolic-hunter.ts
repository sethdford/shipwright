/**
 * Moonshot 8 (ADR-0073): 24/7 Concolic Bug-Hunting Engine.
 *
 * Negates executed branch path conditions (plus base un-negated path) with strict SMT-LIB2
 * injection validation, parses both positive and negative Z3 `(define-fun ...)` witnesses
 * accurately, and enforces a strict no-issue-without-PoC gate.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";
import { isSafeSmtExpr } from "./verified-extract";

export type BugClass = "auth-bypass" | "integer-overflow" | "negative-balance" | "bounds-violation";

export interface ConcolicVar {
  readonly name: string;
  readonly sort: "Int" | "Bool";
}

export interface ConcolicTarget {
  readonly targetId: string;
  readonly bugClass: BugClass;
  readonly vars: readonly ConcolicVar[];
  readonly pathConstraints: readonly string[];
  readonly bugSinkConstraint: string;
}

export interface ConcolicQuery {
  readonly branchIndex: number;
  readonly negatedBranch: string;
  readonly smt2: string;
}

export interface ExploitWitness {
  readonly schema: "concolic-exploit-witness-v1";
  readonly targetId: string;
  readonly bugClass: BugClass;
  readonly reproducible: boolean;
  readonly concreteInputs: Readonly<Record<string, number | boolean>>;
  readonly pocDigest: string;
}

const VALID_VAR_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function validateTarget(target: ConcolicTarget): string {
  const safeId = target.targetId.replace(/[\r\n]/g, " ").trim();
  for (const v of target.vars) {
    if (!VALID_VAR_RE.test(v.name)) throw new Error(`Invalid concolic variable name: ${v.name}`);
  }
  for (const c of target.pathConstraints) {
    if (!isSafeSmtExpr(c)) throw new Error(`Unsafe path constraint: ${c}`);
  }
  if (!isSafeSmtExpr(target.bugSinkConstraint)) {
    throw new Error(`Unsafe bugSinkConstraint: ${target.bugSinkConstraint}`);
  }
  return safeId;
}

export function buildConcolicQueries(target: ConcolicTarget): readonly ConcolicQuery[] {
  const safeId = validateTarget(target);
  const decls = target.vars.map((v) => `(declare-const ${v.name} ${v.sort})`);
  const queries: ConcolicQuery[] = [];
  for (let i = 0; i < target.pathConstraints.length; i++) {
    const prefix = target.pathConstraints.slice(0, i);
    const branch = target.pathConstraints[i] ?? "true";
    const negated = `(not ${branch})`;
    queries.push({
      branchIndex: i,
      negatedBranch: negated,
      smt2: [
        `; Moonshot 8: Concolic branch-flip query #${i} for ${safeId} (${target.bugClass})`,
        "(set-logic QF_LIA)",
        ...decls,
        ...prefix.map((c) => `(assert ${c})`),
        `(assert ${negated})`,
        `(assert ${target.bugSinkConstraint})`,
        "(check-sat)",
        "(get-model)",
      ].join("\n"),
    });
  }
  queries.push({
    branchIndex: target.pathConstraints.length,
    negatedBranch: "base-path",
    smt2: [
      `; Moonshot 8: Concolic base-path query for ${safeId} (${target.bugClass})`,
      "(set-logic QF_LIA)",
      ...decls,
      ...target.pathConstraints.map((c) => `(assert ${c})`),
      `(assert ${target.bugSinkConstraint})`,
      "(check-sat)",
      "(get-model)",
    ].join("\n"),
  });
  return queries;
}

/** Parses Z3 `(define-fun name () Int|Bool value)` lines including negative `(- 5)` literals. */
export function parseZ3ModelWitness(stdout: string): Readonly<Record<string, number | boolean>> {
  const out: Record<string, number | boolean> = {};
  const re =
    /\(define-fun\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+\(\)\s+(Int|Bool)\s+(\(-\s*\d+\)|[^\s()]+)\s*\)/g;
  for (const m of stdout.matchAll(re)) {
    const name = m[1];
    const sort = m[2];
    const raw = (m[3] ?? "").trim();
    if (!name) continue;
    if (sort === "Bool" && (raw === "true" || raw === "false")) {
      out[name] = raw === "true";
    } else if (sort === "Int") {
      const neg = /^\(-\s*(\d+)\)$/.exec(raw);
      const val = neg ? -Number(neg[1]) : Number(raw);
      if (Number.isFinite(val)) out[name] = val;
    }
  }
  return out;
}

export function buildVerifiedExploitWitness(
  target: ConcolicTarget,
  z3Stdout: string,
): ExploitWitness | null {
  const firstLine = z3Stdout.trim().split("\n")[0]?.trim();
  if (firstLine !== "sat") return null;
  const inputs = parseZ3ModelWitness(z3Stdout);
  if (Object.keys(inputs).length === 0) return null;
  return {
    schema: "concolic-exploit-witness-v1",
    targetId: target.targetId,
    bugClass: target.bugClass,
    reproducible: true,
    concreteInputs: inputs,
    pocDigest: sha256Hex(JSON.stringify([target.targetId, target.bugClass, inputs])),
  };
}
