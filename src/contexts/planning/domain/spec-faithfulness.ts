/**
 * Shipwright v8.0 Pillar 1 (`Verus-SpecGym`, arXiv:2605.26457 & `FaithformBench`):
 * 4-Bucket Executable Specification Faithfulness Gate (F1 pure domain).
 *
 * Compiles `REQ-NNN` formal constraints (unary numeric, 2-var/3-var relational, and FSM
 * transitions) into a pure deterministic executable predicate evaluator and probes 4 buckets:
 *   - `pre_comp`:   valid inputs pre-spec MUST accept (catches overly strict / vacuous preconditions)
 *   - `pre_sound`:  invalid inputs pre-spec MUST reject (catches omitted input assumptions)
 *   - `post_comp`:  valid (input, output) states post-spec MUST accept (catches false rejections)
 *   - `post_sound`: buggy (input, output) states post-spec MUST reject (catches weak postconditions)
 */
import { type CompiledSpec, compileFormalSpec, type RequirementAtom } from "./spec-compiler";

export type FaithfulnessBucket = "pre_comp" | "pre_sound" | "post_comp" | "post_sound";

export interface FaithfulnessCase {
  readonly id: string;
  readonly bucket: FaithfulnessBucket;
  readonly description: string;
  readonly values: Readonly<Record<string, number>>;
}

export interface FaithfulnessCaseOutcome {
  readonly id: string;
  readonly bucket: FaithfulnessBucket;
  readonly description: string;
  readonly expectedAccept: boolean;
  readonly actualAccept: boolean;
  readonly passed: boolean;
  readonly violatedReqIds: readonly string[];
}

export interface BucketSummary {
  readonly bucket: FaithfulnessBucket;
  readonly passed: number;
  readonly total: number;
  readonly pct: number;
}

export interface SpecFaithfulnessReport {
  readonly schema: 1;
  readonly source: string;
  readonly specDigest: string;
  readonly verdict: "FAITHFUL" | "UNFAITHFUL";
  readonly faithfulnessPct: number;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly buckets: readonly BucketSummary[];
  readonly failures: readonly FaithfulnessCaseOutcome[];
}

function evalCompare(op: string, a: number, b: number): boolean {
  if (op === ">=") return a >= b;
  if (op === "<=") return a <= b;
  if (op === ">") return a > b;
  if (op === "<") return a < b;
  if (op === "=") return a === b;
  if (op === "!=") return a !== b;
  return true;
}

const NOT_EQUAL = /^\(not (\(=.*\))\)$/;
const COMPARISON = /^\(([<>]?=|[<>]) (\w+) (?:(-?\w+)|\(([+-]) (\w+) (-?\w+)\))\)$/;

/** An atom about a variable without a value can't be violated. */
function evalSmtAtom(expr: string, values: Readonly<Record<string, number>>): boolean {
  const text = expr.trim().replace(/\s+/g, " ");
  const equality = NOT_EQUAL.exec(text)?.[1];
  const [, op = "", left = "", single, sign, first = "", second = ""] =
    COMPARISON.exec(equality ?? text) ?? [];
  const numberFor = (name: string) => (/^-?\d+$/.test(name) ? Number(name) : values[name]);
  const lhs = numberFor(left);
  const a = numberFor(single ?? first);
  const b = single === undefined ? numberFor(second) : 0;
  if (lhs === undefined || a === undefined || b === undefined) return true;
  const holds = evalCompare(op, lhs, sign === "-" ? a - b : a + b);
  return equality === undefined ? holds : !holds;
}

/** Evaluates every compiled numeric, relational, and FSM requirement on a concrete assignment. */
export function evaluateSpecAssignment(
  spec: CompiledSpec,
  values: Readonly<Record<string, number>>,
): { readonly accepted: boolean; readonly violatedReqIds: readonly string[] } {
  const violated: string[] = [];
  for (const req of spec.requirements) {
    if (req.conditional) continue;
    if (req.constraint) {
      const v = values[req.constraint.variable];
      if (v !== undefined && !evalCompare(req.constraint.op, v, req.constraint.value)) {
        violated.push(req.id);
      }
      continue;
    }
    if (req.symbolic && !evalSmtAtom(req.symbolic.smtExpr, values)) {
      violated.push(req.id);
    }
  }
  return { accepted: violated.length === 0, violatedReqIds: violated };
}

function boundaryValueFor(req: RequirementAtom): { valid: number; invalid: number } | null {
  const c = req.constraint;
  if (!c || req.conditional) return null;
  if (c.op === "<=") return { valid: c.value, invalid: c.value + 1 };
  if (c.op === "<") return { valid: c.value - 1, invalid: c.value };
  if (c.op === ">=") return { valid: c.value, invalid: c.value - 1 };
  if (c.op === ">") return { valid: c.value + 1, invalid: c.value };
  if (c.op === "=") return { valid: c.value, invalid: c.value + 1 };
  return { valid: c.value + 1, invalid: c.value };
}

function probesForRequirement(req: RequirementAtom, nextId: () => string): FaithfulnessCase[] {
  const bv = boundaryValueFor(req);
  if (bv && req.constraint) {
    const v = req.constraint.variable;
    return [
      {
        id: nextId(),
        bucket: "pre_comp",
        description: `${req.id} accept (${v}=${bv.valid})`,
        values: { [v]: bv.valid },
      },
      {
        id: nextId(),
        bucket: "pre_sound",
        description: `${req.id} reject (${v}=${bv.invalid})`,
        values: { [v]: bv.invalid },
      },
    ];
  }
  if (req.symbolic?.kind === "state_transition" && req.symbolic.variables[0]) {
    const v = req.symbolic.variables[0];
    const ok = req.symbolic.smtExpr.endsWith(" 1)") ? 1 : 0;
    return [
      {
        id: nextId(),
        bucket: "post_comp",
        description: `${req.id} valid FSM`,
        values: { [v]: ok },
      },
      {
        id: nextId(),
        bucket: "post_sound",
        description: `${req.id} illegal FSM`,
        values: { [v]: 1 - ok },
      },
    ];
  }
  return [];
}

/** Auto-synthesizes 4-bucket boundary and adversarial mutation probes from a compiled spec. */
export function synthesizeFaithfulnessProbes(spec: CompiledSpec): readonly FaithfulnessCase[] {
  let idx = 0;
  const nextId = () => `FC-${++idx}`;
  const cases: FaithfulnessCase[] = [];
  for (const req of spec.requirements) cases.push(...probesForRequirement(req, nextId));
  return cases;
}

const BUCKETS: readonly FaithfulnessBucket[] = ["pre_comp", "pre_sound", "post_comp", "post_sound"];

function summarizeBuckets(outcomes: readonly FaithfulnessCaseOutcome[]): readonly BucketSummary[] {
  return BUCKETS.map((b) => {
    const inB = outcomes.filter((o) => o.bucket === b);
    const passed = inB.filter((o) => o.passed).length;
    return {
      bucket: b,
      passed,
      total: inB.length,
      pct: inB.length === 0 ? 100 : Math.round((passed / inB.length) * 100),
    };
  });
}

/** Evaluates a Markdown spec against 4-bucket faithfulness cases (`Verus-SpecGym` oracle). */
export function evaluateSpecFaithfulness(
  markdown: string,
  customCases?: readonly FaithfulnessCase[],
  source = "spec.md",
): SpecFaithfulnessReport {
  const spec = compileFormalSpec(markdown, source);
  const cases =
    customCases && customCases.length > 0 ? customCases : synthesizeFaithfulnessProbes(spec);
  const outcomes: FaithfulnessCaseOutcome[] = cases.map((tc) => {
    const expectedAccept = tc.bucket === "pre_comp" || tc.bucket === "post_comp";
    const ev = evaluateSpecAssignment(spec, tc.values);
    return {
      id: tc.id,
      bucket: tc.bucket,
      description: tc.description,
      expectedAccept,
      actualAccept: ev.accepted,
      passed: ev.accepted === expectedAccept,
      violatedReqIds: ev.violatedReqIds,
    };
  });
  const failures = outcomes.filter((o) => !o.passed);
  const passedCases = outcomes.length - failures.length;
  const faithfulnessPct =
    outcomes.length === 0 ? 0 : Math.round((passedCases / outcomes.length) * 100);
  return {
    schema: 1,
    source,
    specDigest: spec.specDigest,
    verdict: outcomes.length > 0 && failures.length === 0 ? "FAITHFUL" : "UNFAITHFUL",
    faithfulnessPct,
    totalCases: outcomes.length,
    passedCases,
    buckets: summarizeBuckets(outcomes),
    failures,
  };
}
