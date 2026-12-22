/**
 * Pure F1 CVDP-Verified Verifier Soundness Auditor & Automated Harness Repair
 * (arXiv:2612.29579, Dec 17, 2026).
 *
 * Audits holdout & acceptance test harnesses BEFORE trusting them to gate an agent or ratchet a
 * policy. Detects vacuous tautological assertions, skipped tests, empty catch blocks, zero-assertion
 * test files, missing negative/error-path coverage, and surviving synthetic mutants.
 */

export type VerifierDefectKind =
  | "vacuous_assertion"
  | "zero_assertions"
  | "untested_error_path"
  | "swallowed_exception"
  | "skipped_test"
  | "weak_mutation_kill";

export interface VerifierDefect {
  readonly kind: VerifierDefectKind;
  readonly file: string;
  readonly line: number;
  readonly severity: "critical" | "warning";
  readonly evidence: string;
  readonly repairHint: string;
}

export interface MutationProbeResult {
  readonly mutantId: string;
  readonly operator: "return_null" | "invert_guard" | "noop_body";
  readonly killed: boolean;
  readonly detail: string;
}

export interface SyntheticMutant {
  readonly id: string;
  readonly operator: "return_null" | "invert_guard" | "noop_body";
  readonly mutatedSource: string;
}

export interface TestFileSource {
  readonly path: string;
  readonly content: string;
}

export interface VerifierAuditReport {
  readonly sound: boolean;
  readonly soundnessScore: number;
  readonly filesAudited: number;
  readonly assertionCount: number;
  readonly defects: readonly VerifierDefect[];
  readonly mutationKillRate: number | null;
  readonly repairDirectives: readonly string[];
}

/** `expect(x).toBe(x)`, for a literal or a name, and `assert(true)`. */
const VACUOUS_ASSERTS = [
  /expect\(\s*(true|false|\d+|"[^"]*"|'[^']*')\s*\)\.to(?:Be|Equal)\(\s*\1\s*\)/,
  /expect\(\s*([A-Za-z_$][\w$]*)\s*\)\.to(?:Be|Equal)\(\s*\1\s*\)/,
  /assert\(\s*true\s*\)/,
];
const SKIP_TEST_RE = /\b(?:test|it|describe)\.(?:skip|todo)\s*\(/;
const SWALLOWED_CATCH_RE = /\bcatch\s*(?:\([^)]*\)\s*)?\{\s*(?:\/\/[^\n]*\n\s*)?\}/;
const ASSERTION_CALL_RE = /\b(?:expect|assert|assertEquals)\s*\(/g;
const TEST_BLOCK_RE = /\b(?:test|it)\s*\(/;
const NEGATIVE_PATH_RE =
  /\.toBe\(false\)|\.toThrow|\.not\.|reject|deny|invalid|fail|error|blocked|false\)/i;

function checkLineDefect(
  filePath: string,
  ln: number,
  line: string,
  defects: VerifierDefect[],
): void {
  if (VACUOUS_ASSERTS.some((re) => re.test(line))) {
    defects.push({
      kind: "vacuous_assertion",
      file: filePath,
      line: ln,
      severity: "critical",
      evidence: line.trim().slice(0, 110),
      repairHint: "Replace tautological assertion with a behavioral check against computed output.",
    });
  }
  if (SKIP_TEST_RE.test(line)) {
    defects.push({
      kind: "skipped_test",
      file: filePath,
      line: ln,
      severity: "critical",
      evidence: line.trim().slice(0, 110),
      repairHint: "Enable skipped/todo test or remove dead stub before using as a merge verifier.",
    });
  }
}

function stripLineComments(line: string): string {
  const code = line.replace(/\/\*[\s\S]*?\*\//g, " ");
  const comment = code.search(/(?<!:)\/\//);
  return comment < 0 ? code : `${code.slice(0, comment)} `;
}

function scanFileLines(file: TestFileSource, defects: VerifierDefect[]): number {
  const withoutBlocks = file.content.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const lines = withoutBlocks.split("\n");
  let assertions = 0;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const codeLine = stripLineComments(rawLine);
    assertions += (codeLine.match(ASSERTION_CALL_RE) ?? []).length;
    checkLineDefect(file.path, i + 1, codeLine, defects);
  }
  if (SWALLOWED_CATCH_RE.test(withoutBlocks)) {
    defects.push({
      kind: "swallowed_exception",
      file: file.path,
      line: 1,
      severity: "critical",
      evidence: "Empty catch {} block inside test harness",
      repairHint: "Assert the exact expected error or let unexpected exceptions fail the test.",
    });
  }
  return assertions;
}

function checkFileCoverageHeuristics(
  file: TestFileSource,
  fileAssertions: number,
  defects: VerifierDefect[],
): void {
  if (fileAssertions === 0) {
    defects.push({
      kind: "zero_assertions",
      file: file.path,
      line: 1,
      severity: "critical",
      evidence: TEST_BLOCK_RE.test(file.content)
        ? "Test block declares zero expect()/assert() calls"
        : "Verifier file contains zero executable expect()/assert() calls",
      repairHint: "Add concrete output/invariant assertions so broken implementations cannot pass.",
    });
  } else if (fileAssertions >= 2 && !NEGATIVE_PATH_RE.test(file.content)) {
    defects.push({
      kind: "untested_error_path",
      file: file.path,
      line: 1,
      severity: "warning",
      evidence: `${fileAssertions} assertions found, but zero negative/rejection/error assertions`,
      repairHint: "Add at least one negative test verifying invalid input or failure rejection.",
    });
  }
}

function evaluateMutationProbes(
  probes: readonly MutationProbeResult[],
  defects: VerifierDefect[],
): number | null {
  if (probes.length === 0) return null;
  let killed = 0;
  for (const p of probes) {
    if (p.killed) {
      killed += 1;
    } else {
      defects.push({
        kind: "weak_mutation_kill",
        file: p.mutantId,
        line: 1,
        severity: "critical",
        evidence: `Synthetic mutant (${p.operator}) survived verifier: ${p.detail}`,
        repairHint: `Add a regression assertion that fails when ${p.operator} breaks target behavior.`,
      });
    }
  }
  return killed / probes.length;
}

/** Generates deterministic synthetic broken-code mutants to probe whether a verifier fails on bugs. */
export function generateSyntheticMutants(source: string): readonly SyntheticMutant[] {
  const out: SyntheticMutant[] = [];
  if (source.includes("===")) {
    out.push({
      id: "mut-invert-eq",
      operator: "invert_guard",
      mutatedSource: source.replace("===", "!=="),
    });
  } else if (source.includes(">=")) {
    out.push({
      id: "mut-invert-gte",
      operator: "invert_guard",
      mutatedSource: source.replace(">=", "<"),
    });
  }
  const retMatch = /\breturn\s([^;\n]+);/.exec(source);
  if (retMatch?.[0]) {
    out.push({
      id: "mut-return-null",
      operator: "return_null",
      mutatedSource: source.replace(retMatch[0], "return null as never;"),
    });
  }
  const ifMatch = /\bif\s*\(([^)]+)\)\s*\{/.exec(source);
  if (ifMatch?.[0]) {
    out.push({
      id: "mut-noop-guard",
      operator: "noop_body",
      mutatedSource: source.replace(ifMatch[0], "if (false) {"),
    });
  }
  return out;
}

/** Audits test/eval verifier sources and optional mutation probes for soundness defects. */
export function auditTestSuiteSource(
  files: readonly TestFileSource[],
  mutationProbes: readonly MutationProbeResult[] = [],
): VerifierAuditReport {
  const defects: VerifierDefect[] = [];
  let totalAssertions = 0;
  for (const file of files) {
    const count = scanFileLines(file, defects);
    totalAssertions += count;
    checkFileCoverageHeuristics(file, count, defects);
  }
  const mutationKillRate = evaluateMutationProbes(mutationProbes, defects);
  const criticalCount = defects.filter((d) => d.severity === "critical").length;
  const warningCount = defects.length - criticalCount;
  const penalty = criticalCount * 25 + warningCount * 8;
  const soundnessScore = Math.max(0, 100 - penalty);
  const sound =
    files.length > 0 &&
    criticalCount === 0 &&
    (mutationKillRate === null || mutationKillRate >= 0.8);
  const repairDirectives = [
    ...new Set(defects.map((d) => `[${d.kind}] ${d.file}:${d.line} — ${d.repairHint}`)),
  ];
  return {
    sound,
    soundnessScore,
    filesAudited: files.length,
    assertionCount: totalAssertions,
    defects,
    mutationKillRate,
    repairDirectives,
  };
}

/** Renders a concise human-readable CVDP verifier audit summary. */
export function renderVerifierAuditSummary(report: VerifierAuditReport): string {
  const badge = report.sound ? "✓ SOUND" : "✗ UNSOUND";
  const mutPart =
    report.mutationKillRate === null
      ? ""
      : ` · mutation kill ${(report.mutationKillRate * 100).toFixed(0)}%`;
  const lines = [
    `${badge} verifier audit: score ${report.soundnessScore}/100 (${report.filesAudited} file(s), ${report.assertionCount} assertion(s), ${report.defects.length} defect(s)${mutPart})`,
  ];
  for (const dir of report.repairDirectives.slice(0, 8)) {
    lines.push(`  - ${dir}`);
  }
  return lines.join("\n");
}
