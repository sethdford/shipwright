/**
 * Wave E3: `shipwright lead` / `shipwright spec-sync` application use case.
 * Decomposes goals into grounded ExecutableSpecDags, records HITL approvals,
 * and enforces bidirectional spec-code drift detection in CI (exit 2 on drift).
 */

import { readFlags } from "../../../shared/kernel/flags";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  approveSpecDag,
  detectSpecDrift,
  type ExecutableSpecDag,
  planGoalDag,
} from "../domain/ai-lead";

export interface LeadIO {
  out(text: string): void;
  err(text: string): void;
}

export type LeadSubcommand = "plan" | "approve" | "drift" | "help";

export interface LeadArgs {
  readonly sub: LeadSubcommand;
  readonly goal?: string;
  readonly specPath?: string;
  readonly outPath?: string;
  readonly actor?: string;
  readonly baseRef?: string;
  readonly paths?: readonly string[];
  readonly json: boolean;
}

const HELP_TEXT = [
  "Usage: shipwright lead <plan|approve|drift> [options]  (alias: shipwright spec-sync)",
  "",
  "AI Architect/Product Lead spec DAG planner & bidirectional spec-code drift detector.",
  "",
  "Options:",
  "  --goal <text>        High-level business or engineering objective (for plan)",
  "  --spec <path>        Path to locked ExecutableSpecDag JSON file (for approve/drift)",
  "  --out <path>         Write generated ExecutableSpecDag JSON to file",
  "  --actor <name>       Who approves (default: your name in git)",
  "  --base <ref>         Git base ref for diff drift check (default: HEAD~1)",
  "  --paths <a,b>        Explicit comma-separated changed paths (overrides git diff)",
  "  --json               Emit machine-readable JSON output",
].join("\n");

/** Without a word: `spec-sync --spec <path>` checks for drift, and `lead --goal <text>` plans. */
function subcommandOf(argv: readonly string[]): LeadSubcommand {
  const [first] = argv;
  if (!first || first === "--help" || first === "-h" || first === "help") return "help";
  return argv.includes("--spec") && !argv.includes("--goal") ? "drift" : "plan";
}

export function parseLeadArgs(argv: readonly string[]): LeadArgs {
  const first = argv[0];
  const explicitSub = first === "plan" || first === "approve" || first === "drift" ? first : null;
  const sub: LeadSubcommand = explicitSub ?? subcommandOf(argv);
  const rest = explicitSub ? argv.slice(1) : argv;
  const valued = ["--goal", "--spec", "--out", "--actor", "--base", "--paths"];
  const flags = readFlags(rest, valued);
  const paths = flags.value("--paths")?.split(",");
  return {
    sub,
    goal: flags.value("--goal"),
    specPath: flags.value("--spec"),
    outPath: flags.value("--out"),
    actor: flags.value("--actor"),
    baseRef: flags.value("--base"),
    paths: paths?.map((path) => path.trim()).filter(Boolean),
    json: flags.has("--json"),
  };
}

async function listRepoFiles(ws: WorkspaceStore): Promise<string[]> {
  const res = await ws.run(["git", "ls-files", "src", "dashboard", "docs"]);
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Null when git can't tell, which is not the same as no change. */
async function listChangedFiles(ws: WorkspaceStore, baseRef: string): Promise<string[] | null> {
  const res = await ws.run(["git", "diff", "--name-only", baseRef]);
  if (res.exitCode !== 0) return null;
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

async function handlePlan(
  args: LeadArgs,
  ws: WorkspaceStore,
  io: LeadIO,
  nowIso: string,
): Promise<number> {
  const goal = args.goal?.trim();
  if (!goal) {
    io.err("lead plan requires --goal <text>\n");
    return 1;
  }
  const dag = planGoalDag(goal, await listRepoFiles(ws), nowIso);
  if (args.outPath) await ws.writeText(args.outPath, `${JSON.stringify(dag, null, 2)}\n`);
  io.out(
    args.json
      ? `${JSON.stringify(dag, null, 2)}\n`
      : `Spec DAG ${dag.goalId} (${dag.specFingerprint}): ${dag.nodes.length} nodes, HITL checkpoints: ${dag.hitlCheckpoints.join(", ") || "none"}\n`,
  );
  return 0;
}

async function whoIsHere(ws: WorkspaceStore): Promise<string> {
  const name = await ws.run(["git", "config", "user.name"]);
  return name.exitCode === 0 ? name.stdout.trim() : "";
}

async function handleApprove(
  args: LeadArgs,
  ws: WorkspaceStore,
  io: LeadIO,
  nowIso: string,
): Promise<number> {
  if (!args.specPath) {
    io.err("lead approve requires --spec <path>\n");
    return 1;
  }
  const raw = await ws.readText(args.specPath);
  if (!raw) {
    io.err(`spec file not found: ${args.specPath}\n`);
    return 1;
  }
  const actor = args.actor?.trim() || (await whoIsHere(ws));
  if (!actor) {
    io.err("git knows no name for you. Say who approves with --actor <name>.\n");
    return 1;
  }
  const approved = approveSpecDag(JSON.parse(raw) as ExecutableSpecDag, actor, nowIso);
  await ws.writeText(args.specPath, `${JSON.stringify(approved, null, 2)}\n`);
  io.out(
    args.json
      ? `${JSON.stringify(approved, null, 2)}\n`
      : `Approved spec ${approved.goalId} (${approved.specFingerprint}) by ${approved.approvedBy}\n`,
  );
  return 0;
}

async function handleDrift(args: LeadArgs, ws: WorkspaceStore, io: LeadIO): Promise<number> {
  if (!args.specPath) {
    io.err("lead drift requires --spec <path>\n");
    return 1;
  }
  const raw = await ws.readText(args.specPath);
  if (!raw) {
    io.err(`spec file not found: ${args.specPath}\n`);
    return 1;
  }
  const dag = JSON.parse(raw) as ExecutableSpecDag;
  const base = args.baseRef ?? "HEAD~1";
  const changed = args.paths ?? (await listChangedFiles(ws, base));
  if (!changed) {
    io.err(`git cannot show the changes since ${base}; name another commit with --base\n`);
    return 1;
  }
  const report = detectSpecDrift(dag, changed);
  io.out(
    args.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : `Spec Sync [${wordFor(report.inSync, "IN_SYNC", "DRIFT_DETECTED")}] ${report.specFingerprint} (${report.findings.length} finding(s))\n`,
  );
  return report.inSync ? 0 : 2;
}

export async function runLead(
  argv: readonly string[],
  ws: WorkspaceStore,
  io: LeadIO,
  nowIso = "2026-01-01T00:00:00.000Z",
): Promise<number> {
  const args = parseLeadArgs(argv);
  if (args.sub === "help") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (args.sub === "plan") return handlePlan(args, ws, io, nowIso);
  if (args.sub === "approve") return handleApprove(args, ws, io, nowIso);
  return handleDrift(args, ws, io);
}
