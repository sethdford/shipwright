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
  for (const m of source.matchAll(
    /^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm,
  )) {
    if (m[1]) names.add(m[1]);
  }
  for (const m of source.matchAll(/^([A-Za-z_][A-Za-z0-9_]*)\s*\(\)\s*\{/gm)) {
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

export function scoreTestQuality(file: string, content: string): TestQualityScore {
  const assertions = (content.match(/\b(expect|assert_[a-z_]+)\b/g) ?? []).length;
  const testCases = (content.match(/\b(test|it)\s*\(|assert_/g) ?? []).length;
  const score = Math.min(100, 40 + Math.min(40, assertions * 5) + Math.min(20, testCases * 4));
  const grade = score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : "D";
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
