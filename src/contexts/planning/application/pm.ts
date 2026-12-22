/**
 * Port of `scripts/sw-pm.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { buildPmAnalysis, orchestratePmStages, recommendPmTeam } from "../domain/pm-planner";

export interface PmIO {
  out(line: string): void;
  err(line: string): void;
}

interface PmHistory {
  records: Array<{ issue: string; outcome: string; ts: string }>;
}

const HELP_TEXT = [
  "shipwright pm — Autonomous Product Manager: issue analysis, team & stage planning",
  "",
  "USAGE",
  "  shipwright pm <subcommand> [args]",
  "",
  "SUBCOMMANDS",
  "  analyze <issue>             Analyze issue complexity, scope & risk",
  "  team <issue>                Recommend agent team composition",
  "  orchestrate <issue>         Generate ordered pipeline stages",
  "  recommend <issue> [--json]  Combined team + stages recommendation (always JSON)",
  "  history [--json|--pattern]  Show PM decision history",
  "  learn <issue> <outcome>     Record outcome (success|failure|partial)",
  "  help                        Show this help message",
].join("\n");

function historyPath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/pm-history.json`;
}

async function loadHistory(ws: WorkspaceStore): Promise<PmHistory> {
  const path = historyPath(ws);
  const raw = await ws.readText(path);
  if (raw) {
    try {
      return JSON.parse(raw) as PmHistory;
    } catch {
      /* reset corrupt file */
    }
  }
  const empty: PmHistory = { records: [] };
  await ws.writeText(path, `${JSON.stringify(empty, null, 2)}\n`);
  return empty;
}

async function handleLearn(args: readonly string[], ws: WorkspaceStore, io: PmIO): Promise<number> {
  const issue = args[1] ?? "";
  const outcome = args[2] ?? "";
  if (!issue || !outcome) {
    io.err("Usage: shipwright pm learn <issue> <success|failure|partial>");
    return 1;
  }
  if (!["success", "failure", "partial"].includes(outcome)) {
    io.err(`Invalid outcome: ${outcome} (expected success, failure, or partial)`);
    return 1;
  }
  const hist = await loadHistory(ws);
  hist.records.push({ issue, outcome, ts: new Date().toISOString() });
  await ws.writeText(historyPath(ws), `${JSON.stringify(hist, null, 2)}\n`);
  io.out(`Recorded PM outcome for #${issue}: ${outcome}`);
  return 0;
}

/** The issue's title and body from GitHub, or null when they can't be read. */
async function readIssueText(ws: WorkspaceStore, issue: string): Promise<string | null> {
  if (!/^#?\d+$/.test(issue)) return issue;
  const number = issue.replace("#", "");
  const res = await ws.run(["gh", "issue", "view", number, "--json", "title,body"]);
  if (res.exitCode !== 0) return null;
  const { title = "", body = "" } = JSON.parse(res.stdout) as { title?: string; body?: string };
  return `${title}\n${body}`.trim();
}

async function handlePlanSub(
  sub: string,
  issue: string,
  ws: WorkspaceStore,
  io: PmIO,
): Promise<number> {
  if (!issue) {
    io.err(`Usage: shipwright pm ${sub} <issue>`);
    return 1;
  }
  const text = await readIssueText(ws, issue);
  if (!text) {
    io.err(`Cannot read issue ${issue} from GitHub. Pass its text instead of its number.`);
    return 1;
  }
  const analysis = buildPmAnalysis(issue, text);
  if (sub === "analyze") {
    io.out(JSON.stringify(analysis, null, 2));
    return 0;
  }
  if (sub === "team") {
    io.out(JSON.stringify(recommendPmTeam(analysis), null, 2));
    return 0;
  }
  if (sub === "orchestrate") {
    io.out(JSON.stringify(orchestratePmStages(analysis), null, 2));
    return 0;
  }
  io.out(
    JSON.stringify(
      { analysis, team: recommendPmTeam(analysis), stages: orchestratePmStages(analysis) },
      null,
      2,
    ),
  );
  return 0;
}

export async function runPm(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PmIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "analyze" || sub === "team" || sub === "orchestrate" || sub === "recommend") {
    await loadHistory(ws);
    return handlePlanSub(
      sub,
      args
        .slice(1)
        .filter((a) => a !== "--json")
        .join(" "),
      ws,
      io,
    );
  }
  if (sub === "history") {
    const hist = await loadHistory(ws);
    if (args.includes("--json")) {
      io.out(JSON.stringify(hist));
    } else if (args.includes("--pattern")) {
      io.out(`PM patterns: ${hist.records.length} historical decisions analyzed.`);
    } else {
      io.out(`PM History: ${hist.records.length} recorded outcomes.`);
    }
    return 0;
  }
  if (sub === "learn") return handleLearn(args, ws, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
