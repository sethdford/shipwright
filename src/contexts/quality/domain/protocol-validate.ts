/**
 * Shipwright v17.0 Pillar 1 (ADR-0042): Pure F1 Protocol Specification Types &
 * Fail-Closed SMT-LIB2 Injection Validator.
 */

export interface ProtocolVariable {
  readonly name: string;
  readonly initial: number;
}

export interface ProtocolTransition {
  readonly name: string;
  readonly guardSmt: string;
  readonly updates: Readonly<Record<string, string>>;
}

export interface ProtocolSpec {
  readonly name: string;
  readonly steps: number;
  readonly variables: readonly ProtocolVariable[];
  readonly transitions: readonly ProtocolTransition[];
  readonly safetyInvariantSmt: string;
}

const IDENT_RE = /^[a-zA-Z]\w*$/;
const FORBIDDEN_SMT_WORDS =
  "assert|check-sat|check-sat-assuming|exit|reset|reset-assertions|push|pop|echo|eval|forall|exists|simplify|maximize|minimize";
/** The words above, and every `declare-…`, `define-…`, `set-…` and `get-…` command. */
const FORBIDDEN_SMT_RE = new RegExp(
  String.raw`(?:^|[\s(])(?:${FORBIDDEN_SMT_WORDS}|(?:declare|define|set|get)-[a-z-]+)(?=$|[\s)])`,
  "i",
);

/** Strict fail-closed validator blocking SMT-LIB2 command injection and undeclared placeholders. */
export function validateSmtExpr(
  expr: unknown,
  label: string,
  knownVars: ReadonlySet<string>,
  errors: string[],
): void {
  if (typeof expr !== "string" || !expr.trim()) {
    errors.push(`${label} must be a non-empty SMT-LIB2 expression.`);
    return;
  }
  if (/[\r\n;\\"]/.test(expr)) {
    errors.push(`${label} contains forbidden control/comment characters.`);
    return;
  }
  if (FORBIDDEN_SMT_RE.test(expr)) {
    errors.push(`${label} contains forbidden SMT-LIB2 command keyword.`);
    return;
  }
  let depth = 0;
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === "(") depth++;
    else if (expr[i] === ")") depth--;
    if (depth < 0) {
      errors.push(`${label} has unbalanced closing parenthesis.`);
      return;
    }
  }
  if (depth !== 0) errors.push(`${label} has unbalanced parentheses.`);
  for (const m of expr.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const v = m[1] ?? "";
    if (!knownVars.has(v)) errors.push(`${label} references undeclared variable '{{${v}}}'.`);
  }
}

function validateTransitions(
  transitions: readonly ProtocolTransition[] | undefined,
  knownVars: ReadonlySet<string>,
  errors: string[],
): void {
  if (!Array.isArray(transitions) || transitions.length === 0) {
    errors.push("Protocol must declare at least one transition.");
    return;
  }
  for (const tr of transitions) {
    const name = tr?.name || "unnamed";
    validateSmtExpr(tr?.guardSmt, `transition '${name}' guardSmt`, knownVars, errors);
    if (!tr?.updates || typeof tr.updates !== "object" || Array.isArray(tr.updates)) {
      errors.push(`transition '${name}' updates must be an object.`);
      continue;
    }
    for (const [k, expr] of Object.entries(tr.updates)) {
      if (!knownVars.has(k)) {
        errors.push(`transition '${name}' updates unknown variable '${k}'.`);
        continue;
      }
      validateSmtExpr(expr, `transition '${name}' update '${k}'`, knownVars, errors);
    }
  }
}

export function validateProtocolSpec(spec: ProtocolSpec): readonly string[] {
  const errors: string[] = [];
  if (!spec || typeof spec !== "object") return ["Protocol spec must be an object."];
  if (typeof spec.name !== "string" || !spec.name.trim()) {
    errors.push("Protocol name must be non-empty.");
  }
  if (!Number.isInteger(spec.steps) || spec.steps < 1 || spec.steps > 20) {
    errors.push("steps must be an integer between 1 and 20.");
  }
  if (!Array.isArray(spec.variables) || spec.variables.length === 0) {
    errors.push("Protocol must declare at least one state variable.");
  }
  const seen = new Set<string>();
  for (const v of spec.variables ?? []) {
    if (!v || typeof v.name !== "string" || !IDENT_RE.test(v.name)) {
      errors.push(`Invalid variable identifier '${String(v?.name)}'.`);
    } else if (seen.has(v.name)) {
      errors.push(`Duplicate variable '${v.name}'.`);
    } else {
      seen.add(v.name);
    }
    if (!Number.isInteger(v?.initial)) {
      errors.push(`Variable '${String(v?.name)}' initial must be integer.`);
    }
  }
  validateTransitions(spec.transitions, seen, errors);
  validateSmtExpr(spec.safetyInvariantSmt, "safetyInvariantSmt", seen, errors);
  return errors;
}
