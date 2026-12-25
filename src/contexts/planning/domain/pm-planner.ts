/**
 * Pure domain logic for `shipwright pm` and `shipwright strategic` (F1 — zero I/O).
 */

import type { AssessedIssue } from "./assessed-issue";

export interface PmIssueAnalysis {
  readonly issue: string;
  readonly title: string;
  readonly complexity: number;
  readonly effort: AssessedIssue["effort"];
  readonly risk: AssessedIssue["risk"]["level"];
  /** Files that the issue names; a change may touch more. */
  readonly files_named: number;
  readonly template: string;
  readonly model: string;
  readonly characteristics: {
    readonly is_security: boolean;
    readonly is_performance_critical: boolean;
  };
}

export interface PmTeamPlan {
  readonly template: string;
  readonly roles: readonly string[];
  readonly reasoning: string;
}

export interface PmStagePlan {
  readonly name: string;
  readonly model: string;
  readonly enabled: boolean;
}

export interface StrategicParsedIssue {
  readonly title: string;
  readonly priority: string;
  readonly complexity: string;
  readonly strategyArea: string;
  readonly description: string;
  readonly acceptance: string;
}

const PERFORMANCE = /\b(perf|latency|slow|memory|scal(e|ing|ab))/i;

export function buildPmAnalysis(
  issue: string,
  title: string,
  text: string,
  assessed: AssessedIssue,
): PmIssueAnalysis {
  const security = ["security-sensitive", "known-vulnerability"];
  return {
    issue,
    title,
    complexity: assessed.points,
    effort: assessed.effort,
    risk: assessed.risk.level,
    files_named: assessed.files,
    template: assessed.route.template,
    model: assessed.route.model,
    characteristics: {
      is_security:
        assessed.kind === "security" || assessed.risk.factors.some((f) => security.includes(f)),
      is_performance_critical: PERFORMANCE.test(text),
    },
  };
}

export function recommendPmTeam(analysis: PmIssueAnalysis): PmTeamPlan {
  const { template, complexity } = analysis;
  const roles = ["architect", "builder", "tester", "reviewer"];
  if (analysis.characteristics.is_security) roles.push("security-auditor");
  return {
    template,
    roles,
    reasoning: `Selected ${template} template (${roles.length} roles) for complexity ${complexity}, ${analysis.risk} risk`,
  };
}

export function orchestratePmStages({ model }: PmIssueAnalysis): PmStagePlan[] {
  return [
    { name: "intake", model: "haiku", enabled: true },
    { name: "plan", model, enabled: true },
    { name: "build", model, enabled: true },
    { name: "test", model: "sonnet", enabled: true },
    { name: "review", model, enabled: true },
    { name: "pr", model: "haiku", enabled: true },
  ];
}

export function isStrategicCooldownActive(
  lastCycleEpoch: number | null,
  nowEpoch: number,
  cooldownSeconds = 14400,
): boolean {
  if (lastCycleEpoch === null) return false;
  return nowEpoch - lastCycleEpoch < cooldownSeconds;
}

export function parseStrategicProposals(response: string): StrategicParsedIssue[] {
  const blocks = response
    .split(/^---$/m)
    .map((b) => b.trim())
    .filter((b) => b.includes("ISSUE_TITLE:"));
  return blocks.map((block) => {
    const field = (name: string, fallback = "") =>
      new RegExp(`^${name}:\\s*(.+)$`, "m").exec(block)?.[1]?.trim() ?? fallback;
    const accIdx = block.indexOf("ACCEPTANCE:");
    return {
      title: field("ISSUE_TITLE", "Strategic improvement"),
      priority: field("PRIORITY", "P1"),
      complexity: field("COMPLEXITY", "standard"),
      strategyArea: field("STRATEGY_AREA", "P0: Reliability"),
      description: field("DESCRIPTION", ""),
      acceptance: accIdx >= 0 ? block.slice(accIdx + "ACCEPTANCE:".length).trim() : "",
    };
  });
}
