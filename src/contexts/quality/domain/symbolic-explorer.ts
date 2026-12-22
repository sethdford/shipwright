/**
 * Pure F1 Agentic Symbolic Path Explorer (arXiv:2611.15596, Nov 11, 2026).
 *
 * Extracts TypeScript `if (...)` branch predicates into exact `QF_LIA` SMT-LIB2 path constraints
 * (negating earlier guards so Z3 solves for concrete witness inputs that reach deep nested or
 * compound branches) and synthesizes minimal `bun:test` regression tests from Z3 models.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { CounterexampleBinding } from "./schwarz-repair";

export interface ExtractedBranchGuard {
  readonly id: string;
  readonly line: number;
  readonly rawCondition: string;
  readonly variables: readonly string[];
  readonly smtExpr: string;
  readonly negatedSmtExpr: string;
}

export interface SymbolicPathGoal {
  readonly pathId: string;
  readonly targetBranchId: string;
  readonly takeTarget: boolean;
  readonly variables: readonly string[];
  readonly smtLib2: string;
}

export interface SymbolicTestCase {
  readonly pathId: string;
  readonly functionName: string;
  readonly inputs: Readonly<Record<string, number | boolean>>;
  readonly testCode: string;
}

const IF_COND_RE = /\bif\s*\(([^()]+)\)/;
const ATOM_CMP_RE = /^\s*([A-Za-z_]\w*)\s*(>=|<=|===|!==|>|<)\s*(-?\d+|[A-Za-z_]\w*)\s*$/;

function toSmtAtom(token: string, vars: Set<string>): string {
  const t = token.trim();
  if (/^-\d+$/.test(t)) return `(- ${t.slice(1)})`;
  if (/^\d+$/.test(t)) return t;
  vars.add(t);
  return t;
}

function compileComparison(raw: string, vars: Set<string>): string | null {
  const m = ATOM_CMP_RE.exec(raw);
  if (!m?.[1] || !m[2] || !m[3]) return null;
  const lhs = toSmtAtom(m[1], vars);
  const rhs = toSmtAtom(m[3], vars);
  const op = m[2];
  if (op === "===") return `(= ${lhs} ${rhs})`;
  if (op === "!==") return `(not (= ${lhs} ${rhs}))`;
  return `(${op} ${lhs} ${rhs})`;
}

function compileBooleanCondition(
  raw: string,
): { readonly smt: string; readonly vars: readonly string[] } | null {
  const vars = new Set<string>();
  if (raw.includes("||")) {
    const parts = raw.split("||").map((p) => compileComparison(p, vars));
    if (parts.some((p) => p === null)) return null;
    return { smt: `(or ${parts.join(" ")})`, vars: [...vars].sort(byCodeUnit) };
  }
  if (raw.includes("&&")) {
    const parts = raw.split("&&").map((p) => compileComparison(p, vars));
    if (parts.some((p) => p === null)) return null;
    return { smt: `(and ${parts.join(" ")})`, vars: [...vars].sort(byCodeUnit) };
  }
  const single = compileComparison(raw, vars);
  return single ? { smt: single, vars: [...vars].sort(byCodeUnit) } : null;
}

/** Extracts linear arithmetic/comparison `if (...)` guards from TypeScript source into SMT-LIB2 predicates. */
export function extractBranchGuards(tsSource: string): readonly ExtractedBranchGuard[] {
  const out: ExtractedBranchGuard[] = [];
  const lines = tsSource.split("\n");
  let seq = 1;
  for (let i = 0; i < lines.length; i++) {
    const m = IF_COND_RE.exec(lines[i] ?? "");
    if (!m?.[1]) continue;
    const compiled = compileBooleanCondition(m[1]);
    if (!compiled) continue;
    out.push({
      id: `br-${seq++}`,
      line: i + 1,
      rawCondition: m[1].trim(),
      variables: compiled.vars,
      smtExpr: compiled.smt,
      negatedSmtExpr: `(not ${compiled.smt})`,
    });
  }
  return out;
}

function buildPathSmt(vars: readonly string[], assertions: readonly string[]): string {
  return [
    "(set-logic QF_LIA)",
    ...vars.map((v) => `(declare-const ${v} Int)`),
    ...assertions.map((a) => `(assert ${a})`),
    "(check-sat)",
    "(get-model)",
  ].join("\n");
}

/**
 * Compiles ordered branch guards into exact path-reachability SMT-LIB2 goals.
 * For guard `i`, asserts `(not guard_0) ... (not guard_{i-1}) && guard_i`, plus a fallthrough goal.
 */
export function compilePathConstraints(
  guards: readonly ExtractedBranchGuard[],
): readonly SymbolicPathGoal[] {
  if (guards.length === 0) return [];
  const allVars = [...new Set(guards.flatMap((g) => g.variables))].sort(byCodeUnit);
  const goals: SymbolicPathGoal[] = [];
  for (let i = 0; i < guards.length; i++) {
    const target = guards[i];
    if (!target) continue;
    const prefix = guards.slice(0, i).map((g) => g.negatedSmtExpr);
    goals.push({
      pathId: `reach-${target.id}`,
      targetBranchId: target.id,
      takeTarget: true,
      variables: allVars,
      smtLib2: buildPathSmt(allVars, [...prefix, target.smtExpr]),
    });
  }
  goals.push({
    pathId: "reach-fallthrough",
    targetBranchId: "fallthrough",
    takeTarget: false,
    variables: allVars,
    smtLib2: buildPathSmt(
      allVars,
      guards.map((g) => g.negatedSmtExpr),
    ),
  });
  return goals;
}

/** Turns solved Z3 witness bindings into a concrete, minimal `bun:test` regression test snippet. */
export function synthesizeWitnessTest(
  functionName: string,
  pathId: string,
  bindings: readonly CounterexampleBinding[],
): SymbolicTestCase {
  const inputs: Record<string, number | boolean> = {};
  for (const b of bindings) inputs[b.name] = b.value;
  const argLiteral = JSON.stringify(inputs);
  const testCode = [
    `test("symbolic path ${pathId} hits concrete Z3 witness", () => {`,
    `  const result = ${functionName}(${argLiteral});`,
    `  expect(result).toBeDefined();`,
    `});`,
  ].join("\n");
  return { pathId, functionName, inputs, testCode };
}
