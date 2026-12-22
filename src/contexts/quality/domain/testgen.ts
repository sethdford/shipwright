/**
 * Test generation & coverage analysis domain (`shipwright testgen`).
 * Pure domain (F1): no I/O or Node/Bun built-ins.
 */

export interface CoverageReport {
  readonly target: string;
  readonly totalFunctions: number;
  readonly testedFunctions: readonly string[];
  readonly untestedFunctions: readonly string[];
  readonly coveragePct: number;
}

export interface TestQualityScore {
  readonly file: string;
  readonly assertions: number;
  readonly testCases: number;
  readonly score: number;
  readonly grade: "A" | "B" | "C" | "D";
}

export function renderTestgenHelp(): string {
  return [
    "shipwright testgen — Test Generation, Coverage & Quality Analysis",
    "",
    "USAGE:",
    "  shipwright testgen <command> [args]",
    "",
    "COMMANDS:",
    "  coverage <file> [json]   Analyze function test coverage for a target file",
    "  gaps <file>              List untested functions in a target file",
    "  quality <test-file>      Score assertion density and quality of a test file",
    "  threshold show|set <N>   Show or update coverage threshold percentage",
    "  help                     Show this help message",
  ].join("\n");
}

export function extractFunctionNames(source: string): readonly string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_]\w*)\s*\(/gm)) {
    if (m[1]) names.add(m[1]);
  }
  for (const m of source.matchAll(
    /^(?:export )?const ([A-Za-z_]\w*)[^=\n]{0,200}= ?(.{0,400})/gm,
  )) {
    if (m[1] && /^(?:async )?(?:\(|\w+ =>)/.test(m[2] ?? "") && m[2]?.includes("=>"))
      names.add(m[1]);
  }
  for (const m of source.matchAll(/^([A-Za-z_]\w*)\s*\(\)\s*\{/gm)) {
    if (m[1]) names.add(m[1]);
  }
  return [...names];
}

export function analyzeFileCoverage(
  target: string,
  source: string,
  testSource: string,
): CoverageReport {
  const fns = extractFunctionNames(source);
  const tested = fns.filter((fn) => testSource.includes(fn));
  const untested = fns.filter((fn) => !testSource.includes(fn));
  const coveragePct = fns.length > 0 ? Math.round((tested.length / fns.length) * 100) : 100;
  return {
    target,
    totalFunctions: fns.length,
    testedFunctions: tested,
    untestedFunctions: untested,
    coveragePct,
  };
}

function gradeFor(score: number) {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  return "D";
}

export function scoreTestQuality(file: string, content: string): TestQualityScore {
  const assertions = (content.match(/\b(expect|assert_[a-z_]+)\b/g) ?? []).length;
  const testCases = (content.match(/\b(test|it)\s*\(|assert_/g) ?? []).length;
  const score = Math.min(100, 40 + Math.min(40, assertions * 5) + Math.min(20, testCases * 4));
  const grade = gradeFor(score);
  return { file, assertions, testCases, score, grade };
}

export function renderCoverageHuman(r: CoverageReport): string {
  return [
    `Coverage Analysis: ${r.target}`,
    `  Functions: ${r.testedFunctions.length}/${r.totalFunctions} (${r.coveragePct}%)`,
    ...(r.untestedFunctions.length > 0
      ? [`  Untested:  ${r.untestedFunctions.join(", ")}`]
      : ["  Untested:  none"]),
  ].join("\n");
}
