import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { assessIssue } from "../../intelligence";
import type { DaemonPorts } from "../daemon-ports";
import type { DaemonConfig } from "../domain/daemon-config";
import { renderTriageTable, type TriageRowView } from "../domain/daemon-render";
import {
  type DaemonIssue,
  extractIssueDependencies,
  type QualityMemory,
  scoreIssue,
  selectPipelineTemplate,
  sortByPriority,
  type TemplateWeight,
} from "../domain/daemon-triage";
import { loadDaemonConfig } from "./daemon-control";
import { appendDaemonEvent } from "./daemon-journal";

export interface TriageResult {
  readonly rows: readonly TriageRowView[];
  readonly output: string;
}

/** By `priority_labels`, and the best triage score first among issues of the same rank. */
export function inTriageOrder(
  issues: readonly DaemonIssue[],
  config: DaemonConfig,
  nowEpochSec: number,
): DaemonIssue[] {
  const points = (issue: DaemonIssue) =>
    scoreIssue(issue, { nowEpochSec, effort: assessIssue(issue).effort }).score;
  const scored = issues.map((issue) => ({ issue, score: points(issue) }));
  const best = scored.toSorted((a, b) => b.score - a.score || a.issue.number - b.issue.number);
  return sortByPriority(
    best.map(({ issue }) => issue),
    config.priorityLabels,
  );
}

/** True while an issue that this one names as a dependency is open, or can't be read. */
export async function isBlockedIssue(ports: DaemonPorts, issue: DaemonIssue): Promise<boolean> {
  const deps = extractIssueDependencies(`${issue.title} ${issue.body}`);
  for (const dep of deps) {
    const closed = await ports.issues.isIssueClosed(dep);
    if (!closed.ok || !closed.value) return true;
  }
  return false;
}

async function scoreOneIssue(
  ports: DaemonPorts,
  issue: DaemonIssue,
  config: DaemonConfig,
  quality: QualityMemory | null,
  weights: Readonly<Record<string, TemplateWeight>> | null,
): Promise<TriageRowView> {
  const nowSec = Math.floor(ports.now() / 1000);
  const isBlocked = await isBlockedIssue(ports, issue);
  const breakdown = scoreIssue(issue, {
    nowEpochSec: nowSec,
    isBlocked,
    effort: assessIssue(issue).effort,
  });
  const template = selectPipelineTemplate({
    autoTemplate: config.autoTemplate,
    defaultTemplate: config.pipelineTemplate,
    labels: issue.labels,
    templateMap: config.templateMap,
    quality,
    weights: weights ?? undefined,
  });
  await appendDaemonEvent(ports, "daemon.triage", new Date(ports.now()).toISOString(), {
    issue: issue.number,
    score: breakdown.score,
    priority: breakdown.priority,
    age: breakdown.age,
    complexity: breakdown.complexity,
    dependency: breakdown.dependency,
    type: breakdown.type,
    memory: breakdown.memory,
  });
  return {
    score: breakdown.score,
    issue: issue.number,
    title: issue.title || "—",
    template,
    labels: issue.labels.join(", "),
  };
}

/** `shipwright daemon triage`: scores open labeled issues and selects templates. */
export async function runDaemonTriage(
  ports: DaemonPorts,
  opts: { readonly configPath?: string; readonly noGithub: boolean; readonly json: boolean },
): Promise<Result<TriageResult, AdapterError>> {
  if (opts.noGithub) {
    return err({ kind: "failed", message: "Triage requires GitHub access (--no-github is set)" });
  }
  const loaded = await loadDaemonConfig(ports, opts.configPath);
  if (!loaded.ok) return loaded;
  const config = loaded.value.config;
  const listed = await ports.issues.listOpenIssues(config.watchLabel, 50);
  if (!listed.ok) return listed;
  const [quality, weights] = await Promise.all([
    ports.obs.readQualityMemory(),
    ports.obs.readTemplateWeights(),
  ]);
  const rows: TriageRowView[] = [];
  for (const issue of listed.value) {
    rows.push(await scoreOneIssue(ports, issue, config, quality, weights));
  }
  rows.sort((a, b) => b.score - a.score);
  const output = opts.json
    ? JSON.stringify(rows, null, 2)
    : renderTriageTable(rows, config.watchLabel);
  return ok({ rows, output });
}
