/** Pure F1 CLI arg parser and renderers for `shipwright memory`. */
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { GlobalMemorySnapshot, RepoMemorySnapshot } from "./memory";
import { type FactoryLesson, renderLessonsPromptSection } from "./postmortem-memory";

export type MemoryCommandRequest =
  | { readonly kind: "help" }
  | { readonly kind: "show"; readonly global: boolean }
  | { readonly kind: "search"; readonly query: string; readonly semantic: boolean }
  | { readonly kind: "forget"; readonly all: boolean }
  | { readonly kind: "export" }
  | { readonly kind: "import"; readonly file: string }
  | { readonly kind: "stats" }
  | { readonly kind: "capture"; readonly stateFile: string; readonly artifactsDir: string }
  | { readonly kind: "inject"; readonly stage: string }
  | { readonly kind: "pattern"; readonly subType: string; readonly data: string }
  | { readonly kind: "get"; readonly name: string }
  | { readonly kind: "metric"; readonly name: string; readonly value: string }
  | { readonly kind: "decision"; readonly type: string; readonly summary: string }
  | { readonly kind: "analyze-failure"; readonly logFile: string; readonly stage: string }
  | {
      readonly kind: "fix-outcome";
      readonly pattern: string;
      readonly applied: boolean;
      readonly resolved: boolean;
    }
  | { readonly kind: "search-weighted"; readonly query: string; readonly maxResults: number }
  | { readonly kind: "decay"; readonly days: number }
  | { readonly kind: "ab-report" };

type ParseSubcommand = (rest: readonly string[]) => Result<MemoryCommandRequest, string>;

function positiveOr(otherwise: number, raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  return n > 0 ? n : otherwise;
}

/** A missing value means 30. Anything but a whole number above 0 is refused, never replaced. */
function parseDecay(raw: string | undefined): Result<MemoryCommandRequest, string> {
  if (raw === undefined) return ok({ kind: "decay", days: 30 });
  const days = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (Number.isSafeInteger(days) && days > 0) return ok({ kind: "decay", days });
  return err(`Invalid number of days: '${raw}' (must be a whole number, 1 or more)`);
}

/** Only a number becomes a baseline. It is kept as the text that was typed. */
function parseMetric([name, value]: readonly string[]): Result<MemoryCommandRequest, string> {
  if (!name || value === undefined) return err("Usage: shipwright memory metric <name> <value>");
  // The pattern refuses blanks, hex and "Infinity"; Number refuses "", "1.2.3" and "1e999".
  if (/^[-+.\de]+$/i.test(value) && Number.isFinite(Number(value))) {
    return ok({ kind: "metric", name, value });
  }
  return err(`Invalid value: '${value}' (must be a number)`);
}

const FIX_OUTCOME_USAGE = "Usage: shipwright memory fix-outcome <pattern> <applied> <resolved>";

/** All three are needed, and the last two are true or false. Nothing is guessed. */
function parseFixOutcome([pattern, applied, resolved]: readonly string[]): Result<
  MemoryCommandRequest,
  string
> {
  if (!pattern) return err(FIX_OUTCOME_USAGE);
  if (applied === undefined) return err(`Missing <applied>. ${FIX_OUTCOME_USAGE}`);
  if (resolved === undefined) return err(`Missing <resolved>. ${FIX_OUTCOME_USAGE}`);
  const unknown = [applied, resolved].find((value) => value !== "true" && value !== "false");
  if (unknown !== undefined) return err(`Invalid value: '${unknown}' (must be true or false)`);
  return ok({
    kind: "fix-outcome",
    pattern,
    applied: applied === "true",
    resolved: resolved === "true",
  });
}

const WRITE_SUBCOMMANDS: Readonly<Record<string, ParseSubcommand>> = {
  capture: ([
    stateFile = ".claude/pipeline-state.md",
    artifactsDir = ".claude/pipeline-artifacts",
  ]) => ok({ kind: "capture", stateFile, artifactsDir }),
  inject: ([stage = "build"]) => ok({ kind: "inject", stage }),
  pattern: ([subType = "project", ...data]) =>
    ok({ kind: "pattern", subType, data: data.join(" ") }),
  get: ([name = ""]) => ok({ kind: "get", name }),
  metric: parseMetric,
  decision: ([type, ...summary]) =>
    type && summary[0]
      ? ok({ kind: "decision", type, summary: summary.join(" ") })
      : err("Usage: shipwright memory decision <type> <summary>"),
  "analyze-failure": ([logFile = "", stage = "build"]) =>
    ok({ kind: "analyze-failure", logFile, stage }),
  "fix-outcome": parseFixOutcome,
};

const READ_SUBCOMMANDS: Readonly<Record<string, ParseSubcommand>> = {
  show: (rest) => ok({ kind: "show", global: rest.includes("--global") }),
  search: (rest) => {
    const semantic = rest[0] === "--semantic";
    const query = (semantic ? rest.slice(1) : rest).join(" ").trim();
    return query
      ? ok({ kind: "search", query, semantic })
      : err("Usage: shipwright memory search <keyword>");
  },
  forget: (rest) => ok({ kind: "forget", all: rest.includes("--all") }),
  export: () => ok({ kind: "export" }),
  import: ([file]) =>
    file ? ok({ kind: "import", file }) : err("Usage: shipwright memory import <file>"),
  stats: () => ok({ kind: "stats" }),
  "search-weighted": (rest) =>
    ok({
      kind: "search-weighted",
      query: rest[0] ?? "",
      maxResults: positiveOr(5, rest[2] ?? rest[1]),
    }),
  decay: ([days]) => parseDecay(days),
  "ab-report": () => ok({ kind: "ab-report" }),
};

export function parseMemoryArgs(argv: readonly string[]): Result<MemoryCommandRequest, string> {
  const [sub = "help", ...rest] = argv;
  if (sub === "help" || sub === "--help" || sub === "-h") return ok({ kind: "help" });
  const known = new Map([
    ...Object.entries(READ_SUBCOMMANDS),
    ...Object.entries(WRITE_SUBCOMMANDS),
  ]);
  return known.get(sub)?.(rest) ?? err(`Unknown command: ${sub}`);
}

export function renderMemoryHelp(version: string): string {
  return `shipwright memory v${version} — Persistent Learning & Context System

USAGE
  shipwright memory <command> [options]

COMMANDS
  show                        Display memory for current repo
  show --global               Display cross-repo learnings
  search <words>              Search failures, decisions and lessons by words
  search --semantic <query>   Search by meaning: Claude picks the entries that help
  forget --all                Clear memory for current repo
  export                      Export memory as JSON
  import <file>               Import memory from JSON
  stats                       Show memory size, age, hit rate

PIPELINE INTEGRATION
  capture <state> <artifacts> Capture pipeline learnings
  inject <stage_id>           Inject context for a stage
  pattern                     Detect the project's language, framework and test runner
  pattern <type> <text>       Record a codebase pattern
  metric <name> <value>       Update a performance baseline
  decision <type> <summary>   Record a design decision
  analyze-failure <log> <st>  Analyze failure root cause
  fix-outcome <pat> <a> <r>   Record fix effectiveness
  search-weighted <query>     Weighted recency+relevance search (JSON)
  decay [days]                Decay old failure/decision weights
  ab-report                   Show whether lessons from earlier runs help: with them and without
  lessons save <folder>       Write the lessons from runs to files, one for each run
  lessons load <folder>       Take up the lessons that another machine saved
`;
}

export function renderMemoryShow(
  snap: RepoMemorySnapshot,
  lessons: readonly FactoryLesson[],
): string {
  const lines = [
    "",
    `  Memory: ${snap.repo_name} (${snap.repo_hash})`,
    "  ══════════════════════════════════════════",
    "",
    "  PROJECT PATTERNS",
  ];
  if (snap.patterns) {
    lines.push(
      `    Type:         ${snap.patterns.project.type}`,
      `    Framework:    ${snap.patterns.project.framework}`,
      `    Test Runner:  ${snap.patterns.project.test_runner}`,
      `    Import Style: ${snap.patterns.conventions.import_style}`,
    );
  } else {
    lines.push("    (none detected yet — run `shipwright memory pattern project`)");
  }
  lines.push("", `  FAILURES (${snap.failures.length})`);
  for (const f of snap.failures.slice(0, 10)) {
    lines.push(
      `    - [${f.stage}] ${f.pattern} (seen ${f.seen_count}x, eff ${f.fix_effectiveness_rate}%)`,
    );
  }
  if (snap.decisions.length > 0) {
    lines.push("", `  DECISIONS (${snap.decisions.length})`);
    for (const d of snap.decisions.slice(0, 10)) lines.push(`    - [${d.type}] ${d.summary}`);
  }
  if (lessons.length > 0) {
    lines.push("", `  POST-MERGE LESSONS (${lessons.length})`);
    for (const l of lessons.slice(0, 5)) {
      lines.push(`    - [${l.kind}] ${l.preventiveRule} (${Math.round(l.confidence * 100)}%)`);
    }
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderGlobalMemoryShow(globalMem: GlobalMemorySnapshot): string {
  const lines = [
    "",
    `  Global Cross-Repo Memory (${globalMem.common_patterns.length} patterns)`,
    "",
  ];
  for (const p of globalMem.common_patterns) {
    lines.push(`    - [${p.stage}] ${p.pattern} (seen ${p.seen_count}x)`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderMemoryInject(
  stage: string,
  snap: RepoMemorySnapshot,
  lessons: readonly FactoryLesson[],
): string {
  const lines = [
    `## Memory Context (Stage: ${stage})`,
    "",
    "### Project Patterns",
    snap.patterns
      ? `- Type: ${snap.patterns.project.type}, Framework: ${snap.patterns.project.framework}, Test runner: ${snap.patterns.project.test_runner}, Imports: ${snap.patterns.conventions.import_style}`
      : "- No project patterns recorded yet.",
    "",
    "### Failure Patterns",
    ...(snap.failures.length > 0
      ? snap.failures.slice(0, 8).map((f) => {
          const fix = f.fix ? ` → Fix: ${f.fix}` : "";
          return `- [${f.stage}] ${f.pattern}${fix}`;
        })
      : ["- No failure patterns recorded yet."]),
    "",
    "### Test Failures",
    snap.test_summary || "- No recent test failures recorded.",
    "",
    "### Review Feedback",
    ...(snap.review_findings.length > 0
      ? snap.review_findings.slice(0, 8)
      : ["- No prior review feedback recorded."]),
  ];
  const lessonBlock = renderLessonsPromptSection(lessons);
  if (lessonBlock) lines.push("", lessonBlock.trimEnd());
  lines.push("");
  return `${lines.join("\n")}\n`;
}

export function renderMemoryStats(
  snap: RepoMemorySnapshot,
  globalMem: GlobalMemorySnapshot,
  lessons: readonly FactoryLesson[],
): string {
  return [
    "",
    `  Memory Stats: ${snap.repo_name} (${snap.repo_hash})`,
    `    Patterns detected:  ${snap.patterns ? "yes" : "no"}`,
    `    Failure patterns:   ${snap.failures.length}`,
    `    Design decisions:   ${snap.decisions.length}`,
    `    Metrics tracked:    ${Object.keys(snap.metrics).length}`,
    `    Post-merge lessons: ${lessons.length}`,
    `    Global patterns:    ${globalMem.common_patterns.length}`,
    `    Last updated:       ${snap.updated_at || "never"}`,
    "",
  ].join("\n");
}
