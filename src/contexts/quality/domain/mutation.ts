/** Pure diff-scoped mutation testing domain for `shipwright mutate` (F1: no I/O). */

export type MutationOperator = "equality" | "relational" | "logical" | "boolean" | "arithmetic";

export interface MutantSpec {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly operator: MutationOperator;
  readonly originalLine: string;
  readonly mutatedLine: string;
  readonly description: string;
}

export type MutantStatus = "killed" | "survived" | "timeout";

export interface MutantOutcome {
  readonly mutant: MutantSpec;
  readonly status: MutantStatus;
  readonly durationMs: number;
}

export interface MutationReport {
  readonly schema: 1;
  readonly generatedAt: string;
  readonly baseRef: string;
  readonly testCommand: readonly string[];
  readonly total: number;
  readonly killed: number;
  readonly survived: number;
  readonly timedOut: number;
  /** Null when there was nothing to mutate: no test was tried, so there is no score. */
  readonly scorePct: number | null;
  readonly minScorePct: number;
  readonly verdict: "pass" | "warn" | "fail";
  readonly survivors: readonly MutantSpec[];
}

export interface MutateArgs {
  readonly baseRef: string;
  readonly files: readonly string[];
  readonly testCmd: readonly string[];
  readonly maxMutants: number;
  readonly minScorePct: number;
  readonly timeoutMs: number;
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

const SOURCE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)$/i;
const TEST_FILE_RE =
  /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec|d)\.[a-z]+$|_test\.[a-z]+$/i;

export function isMutableSourceFile(path: string): boolean {
  return SOURCE_FILE_RE.test(path) && !TEST_FILE_RE.test(path);
}

export function parseMutationArgs(args: readonly string[]): MutateArgs {
  let baseRef = "HEAD";
  const files: string[] = [];
  let testCmd: string[] = ["bun", "test"];
  let maxMutants = 30;
  let minScorePct = 70;
  let timeoutMs = 15_000;
  let dryRun = false;
  let json = false;
  let help = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--help" || a === "-h" || a === "help") help = true;
    else if (a === "--json") json = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--base" && args[i + 1]) baseRef = args[++i] ?? "HEAD";
    else if (a === "--file" && args[i + 1]) files.push(args[++i] ?? "");
    else if (a === "--max-mutants" && args[i + 1]) {
      maxMutants = Math.max(1, Number.parseInt(args[++i] ?? "30", 10) || 30);
    } else if (a === "--min-score" && args[i + 1]) {
      minScorePct = Math.min(100, Math.max(0, Number.parseInt(args[++i] ?? "70", 10) || 70));
    } else if (a === "--timeout-ms" && args[i + 1]) {
      timeoutMs = Math.max(500, Number.parseInt(args[++i] ?? "15000", 10) || 15_000);
    } else if (a === "--test-cmd" && args[i + 1]) {
      testCmd = (args[++i] ?? "").trim().split(/\s+/).filter(Boolean);
    } else if (a === "--") {
      const rest = args.slice(i + 1).filter(Boolean);
      if (rest.length > 0) testCmd = [...rest];
      break;
    }
  }
  return { baseRef, files, testCmd, maxMutants, minScorePct, timeoutMs, dryRun, json, help };
}

/** Parses a unified diff and returns 1-indexed added/modified line numbers per source file. */
export function parseChangedLinesByFile(
  diffText: string,
): ReadonlyMap<string, ReadonlySet<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | null = null;
  let newLine = 0;
  for (const line of diffText.split("\n")) {
    const fileMatch = /^\+\+\+\s+b\/(.+)$/.exec(line);
    if (fileMatch?.[1]) {
      currentFile = isMutableSourceFile(fileMatch[1]) ? fileMatch[1] : null;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk?.[1]) {
      newLine = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (!currentFile || newLine === 0) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      let set = result.get(currentFile);
      if (!set) {
        set = new Set<number>();
        result.set(currentFile, set);
      }
      set.add(newLine);
      newLine++;
    } else if (!line.startsWith("-")) {
      newLine++;
    }
  }
  return result;
}

interface MutationRule {
  readonly operator: MutationOperator;
  readonly pattern: RegExp;
  readonly replace: string;
  readonly label: string;
}

const MUTATION_RULES: readonly MutationRule[] = [
  { operator: "equality", pattern: /===/, replace: "!==", label: "flip === to !==" },
  { operator: "equality", pattern: /!==/, replace: "===", label: "flip !== to ===" },
  { operator: "relational", pattern: />=/, replace: ">", label: "tighten >= to >" },
  { operator: "relational", pattern: /<=/, replace: "<", label: "tighten <= to <" },
  { operator: "relational", pattern: / > /, replace: " >= ", label: "loosen > to >=" },
  { operator: "relational", pattern: / < /, replace: " <= ", label: "loosen < to <=" },
  { operator: "logical", pattern: /&&/, replace: "||", label: "flip && to ||" },
  { operator: "logical", pattern: /\|\|/, replace: "&&", label: "flip || to &&" },
  { operator: "boolean", pattern: /\btrue\b/, replace: "false", label: "flip true to false" },
  { operator: "boolean", pattern: /\bfalse\b/, replace: "true", label: "flip false to true" },
  { operator: "arithmetic", pattern: / \+ /, replace: " - ", label: "flip + to -" },
  { operator: "arithmetic", pattern: / - /, replace: " + ", label: "flip - to +" },
];

const SKIP_LINE_RE =
  /^\s*(?:$|\/\/|\/\*|\*|#|import\b|export\s+type\b|interface\b|type\s+\w+\s*=|console\.)/;

function isSafeMutationLine(line: string): boolean {
  if (SKIP_LINE_RE.test(line)) return false;
  if (/^\s*readonly\s+\w+\??:/.test(line)) return false;
  return true;
}

/** Generates targeted single-line mutants for changed (or all) lines of a file. */
export function generateMutantsForFile(
  file: string,
  content: string,
  changedLines: ReadonlySet<number> | null,
  maxCount: number,
  startIndex = 1,
): readonly MutantSpec[] {
  const lines = content.split("\n");
  const mutants: MutantSpec[] = [];
  let seq = startIndex;
  for (let idx = 0; idx < lines.length && mutants.length < maxCount; idx++) {
    const lineNo = idx + 1;
    if (changedLines && !changedLines.has(lineNo)) continue;
    const line = lines[idx] ?? "";
    if (!isSafeMutationLine(line)) continue;
    // Strip single-line comments and quoted strings for operator eligibility check
    const [codeOnly = ""] = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').split("//", 1);
    for (const rule of MUTATION_RULES) {
      if (mutants.length >= maxCount) break;
      if (!rule.pattern.test(codeOnly)) continue;
      const mutatedLine = line.replace(rule.pattern, rule.replace);
      if (mutatedLine === line) continue;
      mutants.push({
        id: `M${seq++}`,
        file,
        line: lineNo,
        operator: rule.operator,
        originalLine: line,
        mutatedLine,
        description: rule.label,
      });
      break;
    }
  }
  return mutants;
}

export function applyMutantToContent(content: string, mutant: MutantSpec): string {
  const lines = content.split("\n");
  const idx = mutant.line - 1;
  if (idx < 0 || idx >= lines.length) return content;
  lines[idx] = mutant.mutatedLine;
  return lines.join("\n");
}

function verdictFor(
  scorePct: number | null,
  meta: {
    readonly generatedAt: string;
    readonly baseRef: string;
    readonly testCommand: readonly string[];
    readonly minScorePct: number;
  },
) {
  if (scorePct === null) return "warn";
  if (scorePct >= meta.minScorePct) return "pass";
  return "fail";
}

export function summarizeMutationRun(
  outcomes: readonly MutantOutcome[],
  meta: {
    readonly generatedAt: string;
    readonly baseRef: string;
    readonly testCommand: readonly string[];
    readonly minScorePct: number;
  },
): MutationReport {
  const total = outcomes.length;
  const killed = outcomes.filter((o) => o.status === "killed").length;
  const timedOut = outcomes.filter((o) => o.status === "timeout").length;
  const survivors = outcomes.filter((o) => o.status === "survived").map((o) => o.mutant);
  const survived = survivors.length;
  const scorePct = total === 0 ? null : Math.round(((killed + timedOut) / total) * 1000) / 10;
  const verdict = verdictFor(scorePct, meta);
  return {
    schema: 1,
    generatedAt: meta.generatedAt,
    baseRef: meta.baseRef,
    testCommand: meta.testCommand,
    total,
    killed,
    survived,
    timedOut,
    scorePct,
    minScorePct: meta.minScorePct,
    verdict,
    survivors,
  };
}

function iconFor(report: MutationReport) {
  if (report.verdict === "pass") return "✓";
  if (report.verdict === "warn") return "⚠";
  return "✗";
}

export function renderMutationReport(report: MutationReport): string {
  const icon = iconFor(report);
  const score =
    report.scorePct === null
      ? "nothing to mutate, so no test was checked"
      : `${report.scorePct}% kill score`;
  const lines = [
    "",
    "━━━ Shipwright Diff-Scoped Mutation Gate ━━━",
    `  Verdict:     ${icon} ${report.verdict.toUpperCase()} (${score}, threshold ${report.minScorePct}%)`,
    `  Mutants:     ${report.total} total · ${report.killed} killed · ${report.timedOut} timeout · ${report.survived} survived`,
    `  Test cmd:    ${report.testCommand.join(" ")}`,
  ];
  if (report.survivors.length > 0) {
    lines.push("", "  SURVIVING MUTANTS (tests did not catch these injected faults):");
    for (const m of report.survivors) {
      lines.push(`    • [${m.id}] ${m.file}:${m.line} (${m.operator}: ${m.description})`);
      lines.push(`        - ${m.originalLine.trim()}`);
      lines.push(`        + ${m.mutatedLine.trim()}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function renderMutationHelp(): string {
  return [
    "shipwright mutate — Diff-scoped mutation testing gate for AI-generated tests",
    "",
    "USAGE",
    "  shipwright mutate [options] [-- <test-cmd...>]",
    "",
    "OPTIONS",
    "  --base <ref>         Git ref to diff against (default: HEAD)",
    "  --file <path>        Explicit source file to mutate (repeatable)",
    "  --test-cmd <cmd>     Test command to run per mutant (default: bun test)",
    "  --max-mutants <n>    Maximum mutants to evaluate (default: 30)",
    "  --min-score <pct>    Minimum kill score % to pass (default: 70)",
    "  --timeout-ms <ms>    Per-mutant test timeout in ms (default: 15000)",
    "  --dry-run            Plan and list mutants without running tests",
    "  --json               Emit structured JSON MutationReport",
    "",
  ].join("\n");
}
