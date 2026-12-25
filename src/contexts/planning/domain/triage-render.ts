/** Pure F1 CLI parsing and renderers for `shipwright triage`. */
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { PrioritizedIssue, TriageCommandRequest, TriageReportSummary } from "./triage";

function parseAnalyzeArgs(
  rest: readonly string[],
  globalAi: boolean,
): Result<TriageCommandRequest, string> {
  let useAi = globalAi;
  let text: string | undefined;
  let issue = "";
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] ?? "";
    if (a === "--ai") useAi = true;
    else if (a === "--text") text = rest[++i] ?? "";
    else if (!issue) issue = a;
  }
  if (!issue && text === undefined) return err("Usage: triage analyze [--ai] <issue>");
  return ok({
    kind: "analyze",
    issue: issue || "0",
    useAi,
    ...(text !== undefined ? { text } : {}),
  });
}

export function parseTriageArgs(argv: readonly string[]): Result<TriageCommandRequest, string> {
  let idx = 0;
  let globalAi = false;
  if (argv[0] === "--ai") {
    globalAi = true;
    idx = 1;
  }
  const cmd = argv[idx] ?? "help";
  const rest = argv.slice(idx + 1);
  if (cmd === "help" || cmd === "--help" || cmd === "-h") return ok({ kind: "help" });
  if (cmd === "analyze") return parseAnalyzeArgs(rest, globalAi);
  const useAi = globalAi || rest.includes("--ai");
  if (cmd === "label") {
    const issue = rest.find((word) => word !== "--ai") ?? "";
    return issue ? ok({ kind: "label", issue, useAi }) : err("Usage: triage label [--ai] <issue>");
  }
  if (cmd === "team") {
    const issue = rest[0] ?? "";
    return issue ? ok({ kind: "team", issue }) : err("Usage: triage team <issue>");
  }
  if (cmd === "prioritize") return ok({ kind: "prioritize" });
  if (cmd === "batch") return ok({ kind: "batch", useAi });
  if (cmd === "report") return ok({ kind: "report" });
  return err(`Unknown subcommand: ${cmd}`);
}

export function renderTriageHelp(): string {
  return `shipwright triage — Intelligent Issue Labeling & Prioritization

USAGE
  shipwright triage <subcommand> [options]

SUBCOMMANDS
  analyze [--ai] <issue>  Analyze issue and suggest labels (outputs JSON)
  analyze --text <text>   Classify arbitrary issue text offline (outputs JSON)
  label [--ai] <issue>    Apply suggested labels to issue
  prioritize              Score and rank all open issues by priority
  team <issue>            Recommend team size & pipeline template
  batch [--ai]            Analyze + label all unlabeled open issues
  report                  Show triage statistics (type, complexity, priority)
  help                    Show this help message

--ai has Claude read each issue. Without it, and when Claude gives no answer, word rules decide.
`;
}

export function renderPrioritizeOutput(ranked: readonly PrioritizedIssue[]): string {
  const lines = [
    "",
    "Prioritized Backlog",
    "─────────────────────────────────────────────────────────────────",
    "",
  ];
  for (const item of ranked) {
    lines.push(
      `  #${item.number} ${item.score.toFixed(1)}  ${item.title} [type:${item.type} complexity:${item.complexity} risk:${item.risk}]`,
    );
  }
  lines.push("", `▸ Output: ${ranked.length} issues ranked`, "");
  return lines.join("\n");
}

export function renderTriageReport(summary: TriageReportSummary): string {
  const section = (title: string, map: Readonly<Record<string, number>>) => [
    title,
    ...Object.entries(map).map(([k, v]) => `  ${k}: ${v}`),
    "",
  ];
  return [
    "",
    "Triage Report",
    "─────────────────────────────────────────────────────────────────",
    "",
    ...section("By Type:", summary.byType),
    ...section("By Complexity:", summary.byComplexity),
    ...section("By Priority:", summary.byPriority),
  ].join("\n");
}
