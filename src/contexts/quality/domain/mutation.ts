/** Pure diff-scoped mutation testing domain for `shipwright mutate` (F1: no I/O). */

import { type Flags, readFlags } from "../../../shared/kernel/flags";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { isTestPath } from "../../../shared/kernel/test-path";
import { type MutationOperator, mutateLine } from "./mutation-line";

export type { MutationOperator } from "./mutation-line";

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

interface Limit {
  readonly name: string;
  readonly otherwise: number;
  readonly means: string;
  readonly fits: (raw: string) => boolean;
}

const wholeAboveZero = (raw: string): boolean =>
  /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) && Number(raw) > 0;
const percent = (raw: string): boolean =>
  raw.trim() !== "" && Number(raw) >= 0 && Number(raw) <= 100;

const WHOLE = { means: "a whole number above 0", fits: wholeAboveZero };
const MAX_MUTANTS: Limit = { name: "--max-mutants", otherwise: 30, ...WHOLE };
const TIMEOUT_MS: Limit = { name: "--timeout-ms", otherwise: 15_000, ...WHOLE };
const MIN_SCORE: Limit = {
  name: "--min-score",
  otherwise: 70,
  means: "a number from 0 to 100",
  fits: percent,
};

/** An option that was not given keeps its default. One without a usable value is refused. */
function readLimit(args: readonly string[], flags: Flags, limit: Limit): Result<number, string> {
  if (!args.includes(limit.name)) return ok(limit.otherwise);
  const raw = flags.value(limit.name) ?? "";
  if (limit.fits(raw)) return ok(Number(raw));
  return err(`${limit.name} must be ${limit.means}, not "${raw}"`);
}

export function parseMutationArgs(args: readonly string[]): Result<MutateArgs, string> {
  const dashes = args.indexOf("--");
  const own = dashes === -1 ? args : args.slice(0, dashes);
  const command = dashes === -1 ? [] : args.slice(dashes + 1).filter(Boolean);
  const valued = ["--base", "--file", "--max-mutants", "--min-score", "--timeout-ms", "--test-cmd"];
  const flags = readFlags(own, valued);
  const testCmd = flags.value("--test-cmd")?.trim().split(/\s+/).filter(Boolean);
  const maxMutants = readLimit(own, flags, MAX_MUTANTS);
  if (!maxMutants.ok) return maxMutants;
  const minScore = readLimit(own, flags, MIN_SCORE);
  if (!minScore.ok) return minScore;
  const timeout = readLimit(own, flags, TIMEOUT_MS);
  if (!timeout.ok) return timeout;
  return ok({
    baseRef: flags.value("--base") ?? "HEAD",
    files: [...flags.all("--file")],
    testCmd: command.length > 0 ? command : (testCmd ?? ["bun", "test"]),
    maxMutants: maxMutants.value,
    minScorePct: minScore.value,
    timeoutMs: Math.max(500, timeout.value),
    dryRun: flags.has("--dry-run"),
    json: flags.has("--json"),
    help: flags.has("--help", "-h", "help"),
  });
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

/** Generates targeted single-line mutants for changed (or all) lines of a file. */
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
  // The verdict reads the exact score: a rounded one can miss a threshold that the run meets.
  const exactPct = total === 0 ? null : ((killed + timedOut) * 100) / total;
  const scorePct = exactPct === null ? null : Math.round(exactPct * 10) / 10;
  const verdict = verdictFor(exactPct, meta);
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
