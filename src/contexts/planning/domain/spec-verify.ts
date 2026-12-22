/** Pure pre-code specification & requirement verifier (`shipwright spec-check`, F1). */

export type SpecFindingKind =
  "contradiction" | "ambiguity" | "missing_criteria" | "missing_edge_case" | "missing_scope";
export type SpecSeverity = "error" | "warn";

export interface SpecFinding {
  readonly kind: SpecFindingKind;
  readonly severity: SpecSeverity;
  readonly message: string;
  readonly evidence?: string;
}

export interface SpecVerificationReport {
  readonly schema: 1;
  readonly readinessScore: number;
  readonly minScore: number;
  readonly verdict: "ready" | "needs_clarification" | "contradictory";
  readonly findings: readonly SpecFinding[];
  readonly clarifyingQuestions: readonly string[];
  readonly metrics: {
    readonly wordCount: number;
    readonly criteriaCount: number;
    readonly contradictions: number;
    readonly ambiguities: number;
  };
}

export interface SpecCheckArgs {
  readonly file: string | null;
  readonly text: string | null;
  readonly minScore: number;
  readonly strict: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

export function parseSpecCheckArgs(args: readonly string[]): SpecCheckArgs {
  let file: string | null = null;
  let text: string | null = null;
  let minScore = 70;
  let strict = false;
  let json = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--strict") strict = true;
    else if ((a === "--file" || a === "-f") && args[i + 1]) file = args[++i] ?? null;
    else if ((a === "--text" || a === "-t") && args[i + 1]) text = args[++i] ?? null;
    else if (a === "--min-score" && args[i + 1]) {
      minScore = Math.min(100, Math.max(0, Number.parseInt(args[++i] ?? "70", 10) || 70));
    } else if (!a.startsWith("-") && file === null && text === null) {
      file = a;
    }
  }
  return { file, text, minScore, strict, json, help };
}

interface ContradictionPair {
  readonly label: string;
  readonly a: RegExp;
  readonly b: RegExp;
  readonly question: string;
}

const CONTRADICTION_PAIRS: readonly ContradictionPair[] = [
  {
    label: "read-only vs write/mutate requirement",
    a: /\bread[-\s]?only\b|\bmust\s+not\s+(?:write|modify|mutate)\b/i,
    b: /\bmust\s+(?:write|persist|mutate|update|delete)\b|\bwrite\s+back\s+to\b/i,
    question: "Should this operation remain strictly read-only, or is mutating state expected?",
  },
  {
    label: "zero-downtime vs offline/restart requirement",
    a: /\bzero[-\s]downtime\b|\bno\s+downtime\b/i,
    b: /\boffline\s+migration\b|\brequires?\s+(?:full\s+)?restart\b|\bmaintenance\s+window\b/i,
    question: "Can this ship with zero downtime, or is a maintenance restart acceptable?",
  },
  {
    label: "no external dependencies vs adding external service/package",
    a: /\b(?:zero|no)\s+external\s+dependenc(?:y|ies)\b/i,
    b: /\b(?:install|add|require)\s+(?:redis|postgres|kafka|external\s+package|third[-\s]party\s+sdk)\b/i,
    question:
      "Must this stay zero-dependency, or is adding the named external dependency approved?",
  },
  {
    label: "backwards-compatible vs breaking change",
    a: /\bbackwards?[-\s]compatible\b|\bno\s+breaking\s+changes?\b/i,
    b: /\bbreaking\s+change\b|\bdrop\s+legacy\s+(?:api|endpoint|field)\b|\bremove\s+deprecated\s+(?:api|endpoint)\b/i,
    question: "Should backwards compatibility be preserved, or is a breaking API change intended?",
  },
];

function detectNumericConflicts(text: string): SpecFinding[] {
  const findings: SpecFinding[] = [];
  const metrics: readonly [string, RegExp][] = [
    ["timeout", /\btimeout\s*(?:(?:of|[=:]|[<>]=?)\s*)?(\d+)\s*(ms|s|sec|seconds|m|min)?\b/gi],
    ["port", /\bport\s*(?:[=:#]\s*)?(\d{2,5})\b/gi],
    ["retry limit", /\b(?:max\s+)?retr(?:y|ies)\s*(?:(?:of|[=:])\s*)?(\d+)\b/gi],
  ];
  for (const [name, re] of metrics) {
    const seen = new Set<string>();
    for (const m of text.matchAll(re)) {
      const val = `${m[1] ?? ""}${(m[2] ?? "").toLowerCase()}`;
      if (val) seen.add(val);
    }
    if (seen.size > 1) {
      findings.push({
        kind: "contradiction",
        severity: "error",
        message: `Conflicting ${name} values specified: ${Array.from(seen).join(" vs ")}`,
        evidence: Array.from(seen).join(", "),
      });
    }
  }
  return findings;
}

const VAGUE_TERMS: readonly { readonly re: RegExp; readonly label: string }[] = [
  { re: /\b(?:TBD|TBA|TODO|FIXME|\?\?\?)\b/, label: "unresolved placeholder (TBD/TODO)" },
  { re: /\b(?:etc\.?|and\s+so\s+on|and\s+more)\b/i, label: "open-ended list ('etc.')" },
  {
    re: /\b(?:as\s+appropriate|if\s+needed|where\s+applicable)\b/i,
    label: "unbounded discretion ('as appropriate')",
  },
  {
    re: /\bhandle\s+errors?\s+gracefully\b/i,
    label: "unspecified error behavior ('handle errors gracefully')",
  },
  {
    re: /\b(?:fast|quickly|performant|low[-\s]latency)\b/i,
    label: "unquantified performance term",
  },
];

const QUANTIFIER_RE = /\b\d+(?:\.\d+)?\s*(?:ms|s|sec|%|mb|gb|kb|rps|req\/s|x|items?|rows?)\b/i;

function detectAmbiguities(text: string): SpecFinding[] {
  const findings: SpecFinding[] = [];
  const sentences = text.split(/(?<=[.!?\n])\s+/);
  const seen = new Set<string>();
  for (const sentence of sentences) {
    for (const term of VAGUE_TERMS) {
      if (seen.has(term.label) || !term.re.test(sentence)) continue;
      if (term.label.includes("performance") && QUANTIFIER_RE.test(sentence)) continue;
      seen.add(term.label);
      findings.push({
        kind: "ambiguity",
        severity: "warn",
        message: `Ambiguous requirement: ${term.label}`,
        evidence: sentence.trim().slice(0, 120),
      });
    }
  }
  return findings;
}

function countAcceptanceCriteria(text: string): number {
  const checklist = (text.match(/^[ \t]*[-*]\s+\[[ xX]\]/gm) ?? []).length;
  const gwt = (text.match(/\b(?:Given|When|Then)\b/g) ?? []).length >= 3 ? 1 : 0;
  const musts = (
    text.match(/\bmust\s+(?:return|emit|reject|fail|exit|create|reject|block|pass)\b/gi) ?? []
  ).length;
  return checklist + gwt + musts;
}

function checkCompleteness(text: string, findings: SpecFinding[], questions: string[]): number {
  const criteriaCount = countAcceptanceCriteria(text);
  if (criteriaCount === 0) {
    findings.push({
      kind: "missing_criteria",
      severity: "warn",
      message:
        "No verifiable acceptance criteria found (add checklist items, Given/When/Then, or concrete 'must return/reject' assertions)",
    });
    questions.push("What concrete acceptance criteria or tests prove this change is complete?");
  }
  if (
    !/\b(?:error|fail|invalid|timeout|reject|edge\s+case|empty|null|missing|401|403|404|500)\b/i.test(
      text,
    )
  ) {
    findings.push({
      kind: "missing_edge_case",
      severity: "warn",
      message: "No failure modes or edge cases described",
    });
    questions.push("How should invalid inputs, failures, or timeouts behave?");
  }
  if (
    !/\b(?:src\/|scripts\/|dashboard\/|docs\/|endpoint|command|module|file|scope|out\s+of\s+scope)\b/i.test(
      text,
    )
  ) {
    findings.push({
      kind: "missing_scope",
      severity: "warn",
      message: "No target modules, files, endpoints, or scope boundaries named",
    });
    questions.push("Which modules/files are in scope, and what is explicitly out of scope?");
  }
  return criteriaCount;
}

function scoreSpec(wordCount: number, findings: readonly SpecFinding[], minScore: number) {
  const contradictions = findings.filter((f) => f.kind === "contradiction").length;
  const ambiguities = findings.filter((f) => f.kind === "ambiguity").length;
  let score = 100;
  if (wordCount < 15) score -= 25;
  score -= contradictions * 35;
  score -= ambiguities * 10;
  score -= findings.filter((f) => f.kind.startsWith("missing_")).length * 15;
  const readinessScore = Math.max(0, Math.min(100, score));
  const verdict: SpecVerificationReport["verdict"] =
    contradictions > 0
      ? "contradictory"
      : readinessScore >= minScore
        ? "ready"
        : "needs_clarification";
  return { readinessScore, verdict, contradictions, ambiguities };
}

/** Statically verifies a specification or issue description before code generation. */
export function verifySpec(text: string, minScore = 70): SpecVerificationReport {
  const trimmed = text.trim();
  const findings: SpecFinding[] = [];
  const questions: string[] = [];
  for (const pair of CONTRADICTION_PAIRS) {
    if (pair.a.test(trimmed) && pair.b.test(trimmed)) {
      findings.push({
        kind: "contradiction",
        severity: "error",
        message: `Contradictory requirements detected: ${pair.label}`,
      });
      questions.push(pair.question);
    }
  }
  for (const nf of detectNumericConflicts(trimmed)) {
    findings.push(nf);
    questions.push(`Please resolve: ${nf.message}`);
  }
  findings.push(...detectAmbiguities(trimmed));
  const criteriaCount = checkCompleteness(trimmed, findings, questions);
  const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
  const { readinessScore, verdict, contradictions, ambiguities } = scoreSpec(
    wordCount,
    findings,
    minScore,
  );
  return {
    schema: 1,
    readinessScore,
    minScore,
    verdict,
    findings,
    clarifyingQuestions: questions,
    metrics: { wordCount, criteriaCount, contradictions, ambiguities },
  };
}

export function renderSpecReport(report: SpecVerificationReport): string {
  const icon =
    report.verdict === "ready" ? "✓" : report.verdict === "needs_clarification" ? "⚠" : "✗";
  const lines = [
    "",
    "━━━ Shipwright Pre-Code Spec Verifier ━━━",
    `  Verdict:     ${icon} ${report.verdict.toUpperCase()} (readiness ${report.readinessScore}/100, threshold ${report.minScore})`,
    `  Metrics:     ${report.metrics.wordCount} words · ${report.metrics.criteriaCount} criteria · ${report.metrics.contradictions} contradictions · ${report.metrics.ambiguities} ambiguities`,
  ];
  if (report.findings.length > 0) {
    lines.push("", "  FINDINGS:");
    for (const f of report.findings) {
      const sym = f.severity === "error" ? "✗" : "⚠";
      lines.push(`    ${sym} [${f.kind}] ${f.message}`);
    }
  }
  if (report.clarifyingQuestions.length > 0) {
    lines.push("", "  CLARIFYING QUESTIONS (ask before coding):");
    for (const q of report.clarifyingQuestions) lines.push(`    ? ${q}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderSpecCheckHelp(): string {
  return [
    "shipwright spec-check — Pre-code specification & contradiction verifier",
    "",
    "USAGE",
    "  shipwright spec-check [--file PATH | --text TEXT] [--min-score N] [--strict] [--json]",
    "",
  ].join("\n");
}
