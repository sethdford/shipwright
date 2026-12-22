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
  | { readonly kind: "pattern"; readonly subType: string; readonly data?: string }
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

function parseWriteSubcommand(
  sub: string,
  rest: readonly string[],
): Result<MemoryCommandRequest, string> | null {
  if (sub === "capture") {
    return ok({
      kind: "capture",
      stateFile: rest[0] ?? ".claude/pipeline-state.md",
      artifactsDir: rest[1] ?? ".claude/pipeline-artifacts",
    });
  }
  if (sub === "inject") return ok({ kind: "inject", stage: rest[0] ?? "build" });
  if (sub === "pattern")
    return ok({ kind: "pattern", subType: rest[0] ?? "project", data: rest[1] });
  if (sub === "get") return ok({ kind: "get", name: rest[0] ?? "" });
  if (sub === "metric") {
    return rest[0] && rest[1]
      ? ok({ kind: "metric", name: rest[0], value: rest[1] })
      : err("Usage: shipwright memory metric <name> <value>");
  }
  if (sub === "decision") {
    return rest[0] && rest[1]
      ? ok({ kind: "decision", type: rest[0], summary: rest.slice(1).join(" ") })
      : err("Usage: shipwright memory decision <type> <summary>");
  }
  if (sub === "analyze-failure") {
    return ok({ kind: "analyze-failure", logFile: rest[0] ?? "", stage: rest[1] ?? "build" });
  }
  if (sub === "fix-outcome") {
    return rest[0]
      ? ok({
          kind: "fix-outcome",
          pattern: rest[0],
          applied: rest[1] !== "false",
          resolved: rest[2] === "true",
        })
      : err("Usage: shipwright memory fix-outcome <pattern> <applied> <resolved>");
  }
  return null;
}

export function parseMemoryArgs(argv: readonly string[]): Result<MemoryCommandRequest, string> {
  const sub = argv[0] ?? "help";
  const rest = argv.slice(1);
  if (sub === "help" || sub === "--help" || sub === "-h") return ok({ kind: "help" });
  if (sub === "show") return ok({ kind: "show", global: rest.includes("--global") });
  if (sub === "search") {
    const semantic = rest[0] === "--semantic";
    const query = (semantic ? rest.slice(1) : rest).join(" ").trim();
    return query
      ? ok({ kind: "search", query, semantic })
      : err("Usage: shipwright memory search <keyword>");
  }
  if (sub === "forget") return ok({ kind: "forget", all: rest.includes("--all") });
  if (sub === "export") return ok({ kind: "export" });
  if (sub === "import") {
    return rest[0]
      ? ok({ kind: "import", file: rest[0] })
      : err("Usage: shipwright memory import <file>");
  }
  if (sub === "stats") return ok({ kind: "stats" });
  if (sub === "search-weighted") {
    const maxN = Number.parseInt(rest[2] ?? rest[1] ?? "5", 10);
    return ok({
      kind: "search-weighted",
      query: rest[0] ?? "",
      maxResults: Number.isFinite(maxN) && maxN > 0 ? maxN : 5,
    });
  }
  if (sub === "decay") {
    const days = Number.parseInt(rest[0] ?? "30", 10);
    return ok({ kind: "decay", days: Number.isFinite(days) && days > 0 ? days : 30 });
  }
  if (sub === "ab-report") return ok({ kind: "ab-report" });
  const writeCmd = parseWriteSubcommand(sub, rest);
  if (writeCmd) return writeCmd;
  return err(`Unknown command: ${sub}`);
}

export function renderMemoryHelp(version: string): string {
  return `shipwright memory v${version} — Persistent Learning & Context System

USAGE
  shipwright memory <command> [options]

COMMANDS
  show                        Display memory for current repo
  show --global               Display cross-repo learnings
  search <keyword>            Search memory for keyword
  search --semantic <query>   Semantic search across memory
  forget --all                Clear memory for current repo
  export                      Export memory as JSON
  import <file>               Import memory from JSON
  stats                       Show memory size, age, hit rate

PIPELINE INTEGRATION
  capture <state> <artifacts> Capture pipeline learnings
  inject <stage_id>           Inject context for a stage
  pattern <type> [data]       Record a codebase pattern
  metric <name> <value>       Update a performance baseline
  decision <type> <summary>   Record a design decision
  analyze-failure <log> <st>  Analyze failure root cause
  fix-outcome <pat> <a> <r>   Record fix effectiveness
  search-weighted <query>     Weighted recency+relevance search (JSON)
  decay [days]                Decay old failure/decision weights
  ab-report                   Show whether lessons from earlier runs help: with them and without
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
