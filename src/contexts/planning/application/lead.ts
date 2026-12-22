/**
 * Wave E3: `shipwright lead` / `shipwright spec-sync` application use case.
 * Decomposes goals into grounded ExecutableSpecDags, records HITL approvals,
 * and enforces bidirectional spec-code drift detection in CI (exit 2 on drift).
 */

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
  "  --actor <name>       Human approver identity (for approve)",
  "  --base <ref>         Git base ref for diff drift check (default: HEAD~1)",
  "  --paths <a,b>        Explicit comma-separated changed paths (overrides git diff)",
  "  --json               Emit machine-readable JSON output",
].join("\n");

function subcommandOf(first: string | undefined, invokedAsSpecSync: boolean) {
  if (first === "--help" || first === "-h" || first === "help") return "help";
  if (invokedAsSpecSync) return "drift";
  if (first) return "plan";
  return "help";
}

export function parseLeadArgs(argv: readonly string[], invokedAsSpecSync = false): LeadArgs {
  const first = argv[0];
  const explicitSub = first === "plan" || first === "approve" || first === "drift" ? first : null;
  const sub: LeadSubcommand = explicitSub ?? subcommandOf(first, invokedAsSpecSync);
  const rest = explicitSub ? argv.slice(1) : argv;
  let goal: string | undefined;
  let specPath: string | undefined;
  let outPath: string | undefined;
  let actor: string | undefined;
  let baseRef: string | undefined;
  let paths: string[] | undefined;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") json = true;
    else if (a === "--goal" && rest[i + 1]) goal = rest[++i];
    else if (a === "--spec" && rest[i + 1]) specPath = rest[++i];
    else if (a === "--out" && rest[i + 1]) outPath = rest[++i];
    else if (a === "--actor" && rest[i + 1]) actor = rest[++i];
    else if (a === "--base" && rest[i + 1]) baseRef = rest[++i];
    else if (a === "--paths" && rest[i + 1]) {
      paths = (rest[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return { sub, goal, specPath, outPath, actor, baseRef, paths, json };
}

async function listRepoFiles(ws: WorkspaceStore): Promise<string[]> {
  const res = await ws.run(["git", "ls-files", "src", "dashboard", "docs"]);
  if (res.exitCode !== 0) return [];
  return res.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

async function listChangedFiles(ws: WorkspaceStore, baseRef: string): Promise<string[]> {
  const res = await ws.run(["git", "diff", "--name-only", baseRef]);
  if (res.exitCode !== 0) return [];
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
  const approved = approveSpecDag(
    JSON.parse(raw) as ExecutableSpecDag,
    args.actor ?? "reviewer",
    nowIso,
  );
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
  const changed = args.paths ?? (await listChangedFiles(ws, args.baseRef ?? "HEAD~1"));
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
