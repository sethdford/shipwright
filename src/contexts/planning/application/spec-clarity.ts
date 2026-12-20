/**
 * Shipwright v8.0 Pillar 4 (`SGVR` + Active Ambiguity Entropy Gate):
 * F2 companion application handler for `shipwright spec clarity` and `shipwright spec milestones`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type AmbiguityReport,
  compilePlanMilestones,
  type PlanMilestone,
  scoreIssueAmbiguity,
} from "../domain/sgvr-clarity";

export interface SpecClarityIO {
  out(text: string): void;
  err(text: string): void;
}

function parseClarityArgs(args: readonly string[]): {
  readonly file: string;
  readonly maxEntropy: number;
  readonly json: boolean;
} {
  let file = "";
  let maxEntropy = 0.45;
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if ((a === "--file" || a === "-f") && args[i + 1]) file = args[++i] ?? "";
    else if (a === "--max-entropy" && args[i + 1]) maxEntropy = Number(args[++i]) || 0.45;
    else if (a === "--json") json = true;
  }
  return { file, maxEntropy, json };
}

function renderClarity(report: AmbiguityReport): string {
  const lines = [
    `Spec Clarity Verdict: ${report.verdict} (entropy ${report.entropyScore} / cap ${report.maxEntropy})`,
  ];
  for (const f of report.findings) lines.push(`  - ${f}`);
  for (const q of report.questions) {
    lines.push(`  ? [${q.dimension} gain=${q.informationGain}] ${q.question}`);
  }
  return `${lines.join("\n")}\n`;
}

function renderMilestones(milestones: readonly PlanMilestone[]): string {
  const lines = [`SGVR Milestones: ${milestones.length} executable sub-goals`];
  for (const m of milestones) {
    lines.push(`  - ${m.id} [${m.checkKind}] ${m.title} (${m.checkHint})`);
  }
  return `${lines.join("\n")}\n`;
}

/** Runs `shipwright spec clarity --file <issue.md> [--max-entropy 0.45] [--json]`. */
export async function runSpecClarity(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecClarityIO,
): Promise<number> {
  const { file, maxEntropy, json } = parseClarityArgs(args);
  if (!file) {
    io.err("Usage: shipwright spec clarity --file <issue.md> [--max-entropy 0.45] [--json]\n");
    return 1;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`File not found: ${file}\n`);
    return 1;
  }
  const report = scoreIssueAmbiguity(raw, maxEntropy);
  io.out(json ? `${JSON.stringify(report, null, 2)}\n` : renderClarity(report));
  return report.verdict === "PROCEED" ? 0 : 2;
}

/** Runs `shipwright spec milestones --file <plan.md> [--json]`. */
export async function runSpecMilestones(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecClarityIO,
): Promise<number> {
  const { file, json } = parseClarityArgs(args);
  if (!file) {
    io.err("Usage: shipwright spec milestones --file <plan.md> [--json]\n");
    return 1;
  }
  const raw = await ws.readText(file);
  if (raw === null) {
    io.err(`Plan file not found: ${file}\n`);
    return 1;
  }
  const milestones = compilePlanMilestones(raw);
  const payload = { schema: 1, totalMilestones: milestones.length, milestones };
  io.out(json ? `${JSON.stringify(payload, null, 2)}\n` : renderMilestones(milestones));
  return milestones.length > 0 ? 0 : 2;
}
