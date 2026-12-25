/** Pure diff-scoped mutation testing domain for `shipwright mutate` (F1: no I/O). */

import { readFlags } from "../../../shared/kernel/flags";
import { isTestPath } from "../../../shared/kernel/test-path";

export type MutationOperator =
  "equality" | "relational" | "logical" | "boolean" | "arithmetic" | "condition" | "string";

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
const TYPES_ONLY_RE = /\.d\.[cm]?ts$/i;

export function isMutableSourceFile(path: string): boolean {
  return SOURCE_FILE_RE.test(path) && !TYPES_ONLY_RE.test(path) && !isTestPath(path);
}

const wholeOr = (otherwise: number, raw: string | undefined): number =>
  Number.parseInt(raw ?? "", 10) || otherwise;

export function parseMutationArgs(args: readonly string[]): MutateArgs {
  const dashes = args.indexOf("--");
  const own = dashes === -1 ? args : args.slice(0, dashes);
  const command = dashes === -1 ? [] : args.slice(dashes + 1).filter(Boolean);
  const valued = ["--base", "--file", "--max-mutants", "--min-score", "--timeout-ms", "--test-cmd"];
  const flags = readFlags(own, valued);
  const testCmd = flags.value("--test-cmd")?.trim().split(/\s+/).filter(Boolean);
  return {
    baseRef: flags.value("--base") ?? "HEAD",
    files: [...flags.all("--file")],
    testCmd: command.length > 0 ? command : (testCmd ?? ["bun", "test"]),
    maxMutants: Math.max(1, wholeOr(30, flags.value("--max-mutants"))),
    minScorePct: Math.min(100, Math.max(0, wholeOr(70, flags.value("--min-score")))),
    timeoutMs: Math.max(500, wholeOr(15_000, flags.value("--timeout-ms"))),
    dryRun: flags.has("--dry-run"),
    json: flags.has("--json"),
    help: flags.has("--help", "-h", "help"),
  };
}

/** Parses a unified diff and returns 1-indexed added/modified line numbers per source file. */
/** The file and the line number from which on a line of a diff speaks, if it says so. */
function diffPosition(line: string): { file?: string | null; newLine?: number } | null {
  const file = /^\+\+\+\s+b\/(.+)$/.exec(line)?.[1];
  if (file) return { file: isMutableSourceFile(file) ? file : null };
  const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)?.[1];
  return hunk ? { newLine: Number.parseInt(hunk, 10) } : null;
}

export function parseChangedLinesByFile(
  diffText: string,
): ReadonlyMap<string, ReadonlySet<number>> {
  const result = new Map<string, Set<number>>();
  let at: { file: string | null; newLine: number } = { file: null, newLine: 0 };
  for (const line of diffText.split("\n")) {
    const position = diffPosition(line);
    if (position) at = { ...at, ...position };
    if (position || !at.file || at.newLine === 0 || line.startsWith("-")) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      result.set(at.file, (result.get(at.file) ?? new Set()).add(at.newLine));
    }
    at.newLine++;
  }
  return result;
}

interface MutationRule {
  readonly operator: MutationOperator;
  readonly pattern: RegExp;
  readonly replace: string;
  readonly label: string;
  /** Matched against the whole line, not the code with its strings blanked. Anchored to the start. */
  readonly raw?: true;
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
  // A change of plain checks and returned texts had nothing above to mutate, so it had no score and
  // always waited for a person (#9230). Both rules are anchored at the line start: never in a string.
  {
    operator: "condition",
    pattern: /^(\s*(?:\}\s*else\s+)?(?:if|while)\s*\()/,
    replace: "$1!",
    label: "negate the condition",
    raw: true,
  },
  {
    operator: "string",
    pattern: /^(\s*return\s+)(["'`])(?:\\.|(?!\2).)+\2/,
    replace: '$1""',
    label: "return an empty text",
    raw: true,
  },
];

const SKIP_LINE_RE =
  /^\s*(?:$|\/\/|\/\*|\*|#|import\b|export\s+type\b|interface\b|type\s+\w+\s*=|console\.)/;

function isSafeMutationLine(line: string): boolean {
  if (SKIP_LINE_RE.test(line)) return false;
  if (/^\s*readonly\s+\w+\??:/.test(line)) return false;
  return true;
}

/** Generates targeted single-line mutants for changed (or all) lines of a file. */
/** The first rule that changes the code of a line, with the changed line. */
function mutateLine(line: string): Omit<MutantSpec, "id" | "file" | "line"> | null {
  if (!isSafeMutationLine(line)) return null;
  // Comments and quoted strings do not count: only an operator in the code makes a mutant.
  const [codeOnly = ""] = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""').split("//", 1);
  for (const rule of MUTATION_RULES) {
    const target = rule.raw ? line : codeOnly;
    const mutatedLine = rule.pattern.test(target) ? line.replace(rule.pattern, rule.replace) : line;
    if (mutatedLine === line) continue;
    return {
      operator: rule.operator,
      originalLine: line,
      mutatedLine,
      description: rule.label,
    };
  }
  return null;
}

export function generateMutantsForFile(
  file: string,
  content: string,
  changedLines: ReadonlySet<number> | null,
  maxCount: number,
  startIndex = 1,
): readonly MutantSpec[] {
  const mutants: MutantSpec[] = [];
  for (const [index, text] of content.split("\n").entries()) {
    if (mutants.length >= maxCount) break;
    const line = index + 1;
    const mutant = !changedLines || changedLines.has(line) ? mutateLine(text) : null;
    if (mutant) mutants.push({ id: `M${startIndex + mutants.length}`, file, line, ...mutant });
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
