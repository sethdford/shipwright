/**
 * Pure F1 Schwarz Obligation-Local Solver-Aware Proof Repair & Independent Witness Checker
 * (arXiv:2608.30803, Aug 2026 + arXiv:2611.28704, Nov 2026).
 *
 * Isolates a single failing SMT obligation (never dumping the full file/proof), parses Z3's
 * concrete counterexample model, independently evaluates the safety predicate against those
 * bindings with zero trust in the solver, and escalates SMT theories on `unknown`/`timeout`.
 */

export type SmtTheory = "QF_LIA" | "QF_NIA" | "QF_BV" | "AUFLIA";

export interface CounterexampleBinding {
  readonly name: string;
  readonly sort: "Int" | "Bool";
  readonly value: number | boolean;
}

export interface WitnessPredicate {
  readonly op: ">=" | "<=" | ">" | "<" | "=" | "!=";
  readonly lhs: string;
  readonly rhs: string;
}

type WitnessValue = number | boolean | null;
type SolverStatus = "counterexample" | "unknown" | "timeout";

export interface IndependentWitnessCheck {
  readonly verifiedCounterexample: boolean;
  readonly predicateHeld: boolean;
  readonly lhsValue: WitnessValue;
  readonly rhsValue: WitnessValue;
  readonly reason: string;
}

export interface SchwarzRepairInput {
  readonly obligationId: string;
  readonly status: SolverStatus;
  readonly currentTheory: SmtTheory;
  readonly checkedFacts: readonly string[];
  readonly failingObligation: string;
  readonly rawModel?: string;
  readonly predicate?: WitnessPredicate;
}

export interface SchwarzRepairPacket {
  readonly obligationId: string;
  readonly status: SolverStatus;
  readonly currentTheory: SmtTheory;
  readonly recommendedTheory: SmtTheory;
  readonly checkedFacts: readonly string[];
  readonly failingObligation: string;
  readonly bindings: readonly CounterexampleBinding[];
  readonly witnessCheck: IndependentWitnessCheck | null;
  readonly localLemmaHint: string;
}

const THEORY_LADDER: readonly SmtTheory[] = ["QF_LIA", "QF_NIA", "QF_BV", "AUFLIA"];
const DEFINE_FUN_RE =
  /\(define-fun\s+([a-zA-Z0-9_.-]+)\s+\(\)\s+(Int|Bool)\s+(\(-\s+\d+\)|-?\d+|true|false)\s*\)/g;

/** Parses Z3 `(get-model)` `(define-fun ...)` blocks into typed concrete witness bindings. */
export function parseZ3CounterexampleModel(rawModel: string): readonly CounterexampleBinding[] {
  const out: CounterexampleBinding[] = [];
  const collapsed = rawModel.replace(/\s+/g, " ");
  for (const match of collapsed.matchAll(DEFINE_FUN_RE)) {
    const name = match[1];
    const sort = match[2] as "Int" | "Bool" | undefined;
    const rawVal = match[3];
    if (!name || !sort || !rawVal) continue;
    if (sort === "Bool") {
      out.push({ name, sort, value: rawVal === "true" });
      continue;
    }
    const negMatch = /^\(-\s+(\d+)\)$/.exec(rawVal);
    const num = negMatch ? -Number(negMatch[1]) : Number(rawVal);
    if (Number.isFinite(num)) out.push({ name, sort, value: num });
  }
  return out;
}

function resolveAtom(
  token: string,
  env: ReadonlyMap<string, number | boolean>,
): number | boolean | null {
  const t = token.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+$/.test(t)) return Number(t);
  return env.get(t) ?? null;
}

function evalSimpleExpr(
  expr: string,
  env: ReadonlyMap<string, number | boolean>,
): number | boolean | null {
  const trimmed = expr.trim();
  const binary = /^(.+?)\s([+-])\s(.+)$/.exec(trimmed);
  if (binary) {
    const a = resolveAtom(binary[1] ?? "", env);
    const b = resolveAtom(binary[3] ?? "", env);
    if (typeof a !== "number" || typeof b !== "number") return null;
    return binary[2] === "+" ? a + b : a - b;
  }
  return resolveAtom(trimmed, env);
}

function compareValues(
  op: WitnessPredicate["op"],
  lhs: number | boolean,
  rhs: number | boolean,
): boolean | null {
  if (op === "=") return lhs === rhs;
  if (op === "!=") return lhs !== rhs;
  if (typeof lhs !== "number" || typeof rhs !== "number") return null;
  if (op === ">=") return lhs >= rhs;
  if (op === "<=") return lhs <= rhs;
  if (op === ">") return lhs > rhs;
  return lhs < rhs;
}

/**
 * Independently evaluates `predicate` on Z3's extracted witness bindings (zero trust in solver).
 * Returns `verifiedCounterexample: true` ONLY when the concrete bindings actually falsify the invariant.
 */
export function verifyWitnessIndependently(
  predicate: WitnessPredicate,
  bindings: readonly CounterexampleBinding[],
): IndependentWitnessCheck {
  const env = new Map<string, number | boolean>(bindings.map((b) => [b.name, b.value]));
  const lhsValue = evalSimpleExpr(predicate.lhs, env);
  const rhsValue = evalSimpleExpr(predicate.rhs, env);
  if (lhsValue === null || rhsValue === null) {
    return {
      verifiedCounterexample: false,
      predicateHeld: false,
      lhsValue,
      rhsValue,
      reason: `Unresolved symbol(s) evaluating "${predicate.lhs} ${predicate.op} ${predicate.rhs}"`,
    };
  }
  const held = compareValues(predicate.op, lhsValue, rhsValue);
  if (held === null) {
    return {
      verifiedCounterexample: false,
      predicateHeld: false,
      lhsValue,
      rhsValue,
      reason: `Type mismatch comparing ${typeof lhsValue} ${predicate.op} ${typeof rhsValue}`,
    };
  }
  return {
    verifiedCounterexample: !held,
    predicateHeld: held,
    lhsValue,
    rhsValue,
    reason: held
      ? `Spurious witness: invariant (${lhsValue} ${predicate.op} ${rhsValue}) actually HELD`
      : `Confirmed counterexample: invariant (${lhsValue} ${predicate.op} ${rhsValue}) is FALSE`,
  };
}

/** Escalates SMT logic when solver returns `unknown`/`timeout`; preserves theory on `counterexample`. */
export function selectNextSmtTheory(
  current: SmtTheory,
  status: "counterexample" | "unknown" | "timeout",
): SmtTheory {
  if (status === "counterexample") return current;
  const idx = THEORY_LADDER.indexOf(current);
  if (idx < 0 || idx >= THEORY_LADDER.length - 1) return "AUFLIA";
  return THEORY_LADDER[idx + 1] ?? "AUFLIA";
}

function buildLemmaHint(
  status: "counterexample" | "unknown" | "timeout",
  nextTheory: SmtTheory,
  bindings: readonly CounterexampleBinding[],
  witnessCheck: IndependentWitnessCheck | null,
): string {
  if (status === "counterexample" && witnessCheck?.verifiedCounterexample) {
    const vals = bindings.map((b) => `${b.name}=${String(b.value)}`).join(", ");
    return `Add a precondition/guard rejecting counterexample (${vals}) before executing this obligation.`;
  }
  if (status === "counterexample" && witnessCheck && !witnessCheck.verifiedCounterexample) {
    return `Solver witness could not be independently confirmed (${witnessCheck.reason}); tighten obligation encoding.`;
  }
  return `Solver returned ${status}; split obligation into linear sub-lemmas or escalate logic to ${nextTheory}.`;
}

/** Builds a compact obligation-local Schwarz proof-repair packet. */
export function buildSchwarzRepairPacket(input: SchwarzRepairInput): SchwarzRepairPacket {
  const bindings = input.rawModel ? parseZ3CounterexampleModel(input.rawModel) : [];
  const witnessCheck =
    input.predicate && bindings.length > 0
      ? verifyWitnessIndependently(input.predicate, bindings)
      : null;
  const recommendedTheory = selectNextSmtTheory(input.currentTheory, input.status);
  return {
    obligationId: input.obligationId,
    status: input.status,
    currentTheory: input.currentTheory,
    recommendedTheory,
    checkedFacts: input.checkedFacts.slice(0, 8),
    failingObligation: input.failingObligation,
    bindings,
    witnessCheck,
    localLemmaHint: buildLemmaHint(input.status, recommendedTheory, bindings, witnessCheck),
  };
}

/** Renders the Schwarz obligation-local repair packet as a concise prompt directive. */
export function renderSchwarzRepairDirective(packet: SchwarzRepairPacket): string {
  const lines = [
    `## Schwarz Obligation-Local Proof Repair (${packet.obligationId})`,
    `- Status: \`${packet.status}\` | Logic: \`${packet.currentTheory}\` -> \`${packet.recommendedTheory}\``,
    `- Failing obligation: ${packet.failingObligation}`,
  ];
  if (packet.checkedFacts.length > 0) {
    lines.push(`- Checked facts: ${packet.checkedFacts.join("; ")}`);
  }
  if (packet.bindings.length > 0) {
    const witness = packet.bindings.map((b) => `${b.name}=${String(b.value)}`).join(", ");
    lines.push(`- Counterexample witness: ${witness}`);
  }
  if (packet.witnessCheck) {
    lines.push(
      `- Independent witness check: ${packet.witnessCheck.verifiedCounterexample ? "CONFIRMED" : "UNCONFIRMED"} — ${packet.witnessCheck.reason}`,
    );
  }
  lines.push(`- Local repair directive: ${packet.localLemmaHint}`);
  return lines.join("\n");
}
