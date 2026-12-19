/**
 * Rattle & AnTT Formal Verification Domain Module (F1 — pure logic, no I/O).
 * Parses authentic Anthropic Rattle `.rt` contracts (`requires` / `ensures` / `#[total]`),
 * parses `rattle` / `bazel` proof-obligation output into structured open goals,
 * detects proof-cheating in diffs (`proved = False`, `--unproved`, `axioms`, weakened
 * contracts), and formats self-heal feedback for coding agents.
 */

export interface RattleContractClause {
  readonly fnName: string;
  readonly kind: "requires" | "ensures";
  readonly label?: string;
  readonly expr: string;
  readonly total: boolean;
  readonly line: number;
}

export interface ParsedRattleFile {
  readonly filename: string;
  readonly targets: readonly string[];
  readonly totalFunctions: readonly string[];
  readonly clauses: readonly RattleContractClause[];
}

export interface RattleOpenGoal {
  readonly goalName: string;
  readonly detail: string;
}

export interface RattleCheatingFinding {
  readonly rule:
    | "proved_false"
    | "unproved_flag"
    | "axiom_escape"
    | "ensures_removed"
    | "requires_added";
  readonly line?: number;
  readonly message: string;
}

export interface RattleRunVerdict {
  readonly status:
    | "proved"
    | "open_goals"
    | "cheating_detected"
    | "toolchain_unavailable"
    | "error";
  readonly openGoals: readonly RattleOpenGoal[];
  readonly errors: readonly string[];
  readonly cheating: readonly RattleCheatingFinding[];
}

export interface RattleCertificate {
  readonly schema: 1;
  readonly backend: "rattle";
  readonly toolchainVersion: string;
  readonly file: string;
  readonly targets: readonly string[];
  readonly totalFunctions: readonly string[];
  readonly contractCount: number;
  readonly clauses: readonly RattleContractClause[];
  readonly status: RattleRunVerdict["status"];
  readonly openGoals: readonly RattleOpenGoal[];
  readonly cheating: readonly RattleCheatingFinding[];
  readonly agentFeedback: readonly string[];
}

function extractTargets(source: string): string[] {
  const out: string[] = [];
  const re = /#!\[targets\(([^)]+)\)\]/g;
  for (const m of source.matchAll(re)) {
    const inner = m[1] ?? "";
    for (const q of inner.matchAll(/"([^"]+)"/g)) {
      if (q[1]) out.push(q[1]);
    }
  }
  return out;
}

function matchClause(
  line: string,
): { kind: "requires" | "ensures"; label?: string; expr: string } | null {
  const m = /^\s*(requires|ensures)(?:\s+([a-zA-Z_][a-zA-Z0-9_]*))?\s*\{([^}]+)\}/.exec(line);
  if (!m?.[1] || !m[3]) return null;
  return {
    kind: m[1] as "requires" | "ensures",
    ...(m[2] ? { label: m[2] } : {}),
    expr: m[3].trim(),
  };
}

export function parseRattleContracts(source: string, filename = "lib.rt"): ParsedRattleFile {
  const lines = source.split("\n");
  const totalFunctions: string[] = [];
  const clauses: RattleContractClause[] = [];
  let pendingTotal = false;
  let currentFn = "";
  let currentTotal = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (/^\s*#\[total\]/.test(line)) {
      pendingTotal = true;
      continue;
    }
    const fnMatch = /^\s*(?:pub\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*[<(]/.exec(line);
    if (fnMatch?.[1]) {
      currentFn = fnMatch[1];
      currentTotal = pendingTotal;
      if (pendingTotal) totalFunctions.push(currentFn);
      pendingTotal = false;
      continue;
    }
    if (currentFn) {
      const clause = matchClause(line);
      if (clause) clauses.push({ fnName: currentFn, ...clause, total: currentTotal, line: i + 1 });
      if (line.trim() === "{") currentFn = "";
    }
  }
  return { filename, targets: extractTargets(source), totalFunctions, clauses };
}

export function parseRattleOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
): RattleRunVerdict {
  const combined = `${stdout}\n${stderr}`;
  const openGoals: RattleOpenGoal[] = [];
  const errors: string[] = [];
  for (const raw of combined.split("\n")) {
    const goalMatch = /^\s{2,}goal\s+([^\s:]+)(?::?\s*(.*))?$/i.exec(raw);
    if (goalMatch?.[1]) {
      openGoals.push({ goalName: goalMatch[1], detail: (goalMatch[2] ?? "").trim() });
      continue;
    }
    if (/^\s*error(?:\[[^\]]+\])?:/i.test(raw)) errors.push(raw.trim());
  }
  if (exitCode === 0 && openGoals.length === 0 && errors.length === 0) {
    return { status: "proved", openGoals: [], errors: [], cheating: [] };
  }
  if (openGoals.length > 0) {
    return { status: "open_goals", openGoals, errors, cheating: [] };
  }
  return {
    status: "error",
    openGoals: [],
    errors: errors.length > 0 ? errors : [combined.trim()],
    cheating: [],
  };
}

function checkAddedDiffLine(text: string, lineNum: number): RattleCheatingFinding | null {
  if (/\bproved\s*=\s*False\b/.test(text)) {
    return {
      rule: "proved_false",
      line: lineNum,
      message: "Disallowed `proved = False` in BUILD.bazel — proofs cannot be disabled to pass CI.",
    };
  }
  if (/--unproved\b|\bunproved\b/.test(text) && !/^\s*\/\//.test(text)) {
    return {
      rule: "unproved_flag",
      line: lineNum,
      message:
        "Disallowed `--unproved` / `unproved` bypass — verified builds must close all goals.",
    };
  }
  if (/\baxioms?\b\s*[:={]/.test(text) && !/^\s*\/\//.test(text)) {
    return {
      rule: "axiom_escape",
      line: lineNum,
      message: "Disallowed unreviewed `axiom`/`axioms` escape hatch in Rattle/AnTT proof.",
    };
  }
  if (/^\s*requires(?:\s+[a-zA-Z_][a-zA-Z0-9_]*)?\s*\{/.test(text)) {
    return {
      rule: "requires_added",
      line: lineNum,
      message:
        "Added new `requires` precondition in patch — do not strengthen preconditions to close a goal.",
    };
  }
  return null;
}

export function auditRattleDiffIntegrity(diffText: string): RattleCheatingFinding[] {
  const findings: RattleCheatingFinding[] = [];
  const lines = diffText.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("+") && !line.startsWith("+++")) {
      const f = checkAddedDiffLine(line.slice(1), i + 1);
      if (f) findings.push(f);
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      const removed = line.slice(1);
      if (/^\s*ensures(?:\s+[a-zA-Z_][a-zA-Z0-9_]*)?\s*\{/.test(removed)) {
        findings.push({
          rule: "ensures_removed",
          line: i + 1,
          message:
            "Removed `ensures` postcondition in patch — do not weaken contracts to satisfy proofs.",
        });
      }
    }
  }
  return findings;
}

export function formatRattleFeedbackForAgent(
  verdict: RattleRunVerdict,
  parsed: ParsedRattleFile,
): string[] {
  const notes: string[] = [];
  if (verdict.cheating.length > 0) {
    notes.push(
      "BLOCKED: Proof-cheating detected. Restore original contracts and remove unproved/axiom bypasses.",
    );
    for (const c of verdict.cheating) notes.push(`  - [${c.rule}] ${c.message}`);
    return notes;
  }
  if (verdict.status === "open_goals") {
    notes.push(`Close ${verdict.openGoals.length} open AnTT goal(s) in ${parsed.filename}:`);
    for (const g of verdict.openGoals.slice(0, 8)) {
      notes.push(`  - goal ${g.goalName}${g.detail ? `: ${g.detail}` : ""}`);
    }
    notes.push(
      "Copy exact goal names from .dev output; strengthen loop invariants or add AnTT lemmas (never weaken ensures).",
    );
    return notes;
  }
  if (verdict.status === "toolchain_unavailable") {
    notes.push(
      `Parsed ${parsed.clauses.length} Rattle contract(s) across ${parsed.totalFunctions.length} #[total] fn(s); install Rattle/Bazel (x86-64 Linux) for full AnTT proof checking or use Z3 backend.`,
    );
  }
  return notes;
}

export function buildRattleCertificate(
  parsed: ParsedRattleFile,
  verdict: RattleRunVerdict,
  toolchainVersion: string,
): RattleCertificate {
  return {
    schema: 1,
    backend: "rattle",
    toolchainVersion,
    file: parsed.filename,
    targets: parsed.targets,
    totalFunctions: parsed.totalFunctions,
    contractCount: parsed.clauses.length,
    clauses: parsed.clauses,
    status: verdict.status,
    openGoals: verdict.openGoals,
    cheating: verdict.cheating,
    agentFeedback: formatRattleFeedbackForAgent(verdict, parsed),
  };
}
