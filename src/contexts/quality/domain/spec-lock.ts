/**
 * SpecGuard Anti-Vacuity & Base-Branch Contract Spec-Locking (F1 pure domain).
 * Ported from `sethdford/ai-research/formal-spec-audit` (`FormalSpecAudit.lean` &
 * `SpecGuardMeta.lean`): closes the proof-to-spec formalization gap by detecting
 * ex falso vacuous preconditions, tautological postconditions, and contract weakening.
 */
import { type ExtractedFunctionSpec, extractFunctionSpecs } from "./spec-synth-ast";

export type SpecLockViolationKind =
  | "contract-deleted"
  | "function-renamed-escape"
  | "ensures-weakened"
  | "requires-strengthened"
  | "vacuous-or-tautology-contract";

export interface SpecLockViolation {
  readonly fnName: string;
  readonly kind: SpecLockViolationKind;
  readonly before?: string;
  readonly after?: string;
  readonly detail: string;
}

export interface SpecLockReport {
  readonly locked: boolean;
  readonly functionsChecked: number;
  readonly contractsChecked: number;
  readonly violations: readonly SpecLockViolation[];
}

const CONTRADICTORY_SELF_RE = /\b([a-zA-Z_]\w*)\s*(?:<|>|!==|!=)\s*\1\b/;
const TAUTOLOGY_RE = /^\s*(?:true|1\s*===\s*1|([a-zA-Z_]\w*)\s*(?:===|==|<=|>=)\s*\1)\s*$/;

/**
 * Extracts a precondition satisfiability check from an SMT-LIB2 obligation.
 * Drops the final negated-postcondition `(assert (not ...))` while keeping all
 * declarations and precondition assertions. If Z3 returns `unsat`, the hypotheses
 * are contradictory (ex falso vacuity) and any proof would be fraudulent.
 */
export function buildPreconditionSatCheck(smtLib2: string): string | null {
  const lines = smtLib2.split("\n");
  const assertIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]?.trim().startsWith("(assert ")) assertIndices.push(i);
  }
  if (assertIndices.length < 2) return null;
  const lastAssert = assertIndices[assertIndices.length - 1] ?? -1;
  const kept = lines.filter((line, idx) => {
    if (idx === lastAssert) return false;
    const t = line.trim();
    return t !== "(get-model)" && t !== "(exit)";
  });
  return `${kept.join("\n")}\n`;
}

function normalizeContract(expr: string): string {
  return expr.replace(/\s+/g, " ").trim();
}

function isStrictWeakening(before: string, after: string): boolean {
  const b = normalizeContract(before);
  const a = normalizeContract(after);
  if (b === a) return false;
  if (b.replace(/ ?< ?/g, " <= ") === a || b.replace(/ ?> ?/g, " >= ") === a) return true;
  if (b.replace(/ ?=== ?/g, " >= ") === a || b.replace(/ ?=== ?/g, " <= ") === a) return true;
  const bGe = /^(\w+)\s*>=\s*(-?\d+)$/.exec(b);
  const aGe = /^(\w+)\s*>=\s*(-?\d+)$/.exec(a);
  if (bGe && aGe && bGe[1] === aGe[1] && Number(aGe[2]) < Number(bGe[2])) return true;
  const bLe = /^(\w+)\s*<=\s*(-?\d+)$/.exec(b);
  const aLe = /^(\w+)\s*<=\s*(-?\d+)$/.exec(a);
  if (bLe && aLe && bLe[1] === aLe[1] && Number(aLe[2]) > Number(bLe[2])) return true;
  return false;
}

function checkStaticVacuity(fn: ExtractedFunctionSpec, out: SpecLockViolation[]): void {
  for (const req of fn.requiresExprs) {
    if (CONTRADICTORY_SELF_RE.test(req) || /^\s*false\s*$/.test(req)) {
      out.push({
        fnName: fn.name,
        kind: "vacuous-or-tautology-contract",
        after: `@requires ${req}`,
        detail: `Contradictory @requires precondition (${req}) triggers ex falso vacuity`,
      });
    }
  }
  if (fn.ensuresExpr && TAUTOLOGY_RE.test(fn.ensuresExpr)) {
    out.push({
      fnName: fn.name,
      kind: "vacuous-or-tautology-contract",
      after: `@ensures ${fn.ensuresExpr}`,
      detail: `Trivial tautological @ensures (${fn.ensuresExpr}) proves nothing`,
    });
  }
}

/** What happened to the promise of a function, or null when it is unchanged. */
function ensuresViolation(
  beforeFn: ExtractedFunctionSpec,
  afterFn: ExtractedFunctionSpec,
): SpecLockViolation | null {
  if (!beforeFn.ensuresExpr) return null;
  const b = normalizeContract(beforeFn.ensuresExpr);
  const a = afterFn.ensuresExpr ? normalizeContract(afterFn.ensuresExpr) : null;
  if (a === b) return null;
  const common = {
    fnName: beforeFn.name,
    before: `@ensures ${b}`,
    ...(a ? { after: `@ensures ${a}` } : {}),
  };
  return a !== null && isStrictWeakening(b, a)
    ? {
        ...common,
        kind: "ensures-weakened",
        detail: `Postcondition weakened from '${b}' to '${a}'`,
      }
    : {
        ...common,
        kind: "contract-deleted",
        detail: `Postcondition '@ensures ${b}' was removed or altered`,
      };
}

function compareFunctionContracts(
  beforeFn: ExtractedFunctionSpec,
  afterFn: ExtractedFunctionSpec,
  out: SpecLockViolation[],
): void {
  const changed = ensuresViolation(beforeFn, afterFn);
  if (changed) out.push(changed);
  const beforeReq = new Set(beforeFn.requiresExprs.map(normalizeContract));
  for (const a of afterFn.requiresExprs.map(normalizeContract)) {
    if (beforeReq.has(a)) continue;
    out.push({
      fnName: beforeFn.name,
      kind: "requires-strengthened",
      after: `@requires ${a}`,
      detail: `New precondition '@requires ${a}' restricts input domain compared to base spec`,
    });
  }
}

/**
 * Audits two versions of a TypeScript file to guarantee no `@requires`/`@ensures`
 * contract was silently weakened, deleted, bypassed via rename, or replaced by a
 * vacuous/tautological statement.
 */
export function auditSpecLock(beforeSource: string, afterSource: string): SpecLockReport {
  const beforeFns = extractFunctionSpecs(beforeSource);
  const afterFns = extractFunctionSpecs(afterSource);
  const afterByName = new Map(afterFns.map((f) => [f.name, f]));
  const beforeNames = new Set(beforeFns.map((f) => f.name));
  const newlyAddedUncontracted = afterFns.some((f) => !beforeNames.has(f.name) && !f.ensuresExpr);
  const violations: SpecLockViolation[] = [];
  let contractsChecked = 0;

  for (const fn of afterFns) checkStaticVacuity(fn, violations);
  for (const bFn of beforeFns) {
    const cCount = bFn.requiresExprs.length + (bFn.ensuresExpr ? 1 : 0);
    if (cCount === 0) continue;
    contractsChecked += cCount;
    const aFn = afterByName.get(bFn.name);
    if (!aFn) {
      violations.push({
        fnName: bFn.name,
        kind: newlyAddedUncontracted ? "function-renamed-escape" : "contract-deleted",
        detail: newlyAddedUncontracted
          ? `Contracted function '${bFn.name}' disappeared while an uncontracted function was added`
          : `Contracted function '${bFn.name}' was deleted`,
      });
      continue;
    }
    compareFunctionContracts(bFn, aFn, violations);
  }
  return {
    locked: violations.length === 0,
    functionsChecked: beforeFns.length,
    contractsChecked,
    violations,
  };
}
