/**
 * Pure domain logic for `shipwright pm` and `shipwright strategic` (F1 — zero I/O).
 */

export interface PmIssueAnalysis {
  readonly issue: string;
  readonly title: string;
  readonly file_scope: string;
  readonly complexity: number;
  readonly risk: "low" | "medium" | "high";
  readonly estimated_effort_hours: number;
  readonly estimated_files_affected: number;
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

export function buildPmAnalysis(issue: string, title = "Issue work item"): PmIssueAnalysis {
  const lower = title.toLowerCase();
  const isSecurity = /auth|security|cve|token|secret/.test(lower);
  const isPerf = /perf|latency|memory|scale/.test(lower);
  const complexity = isSecurity || isPerf ? 7 : 5;
  return {
    issue,
    title,
    file_scope: "repository",
    complexity,
    risk: isSecurity ? "high" : "medium",
    estimated_effort_hours: complexity * 1.5,
    estimated_files_affected: complexity >= 7 ? 6 : 3,
    characteristics: { is_security: isSecurity, is_performance_critical: isPerf },
  };
}

export function recommendPmTeam(analysis: Partial<PmIssueAnalysis>): PmTeamPlan {
  const roles = ["architect", "builder", "tester", "reviewer"];
  if (analysis.characteristics?.is_security || analysis.risk === "high") {
    roles.push("security-auditor");
  }
  const template = (analysis.complexity ?? 5) >= 7 ? "full" : "standard";
  return {
    template,
    roles,
    reasoning: `Selected ${template} template (${roles.length} roles) for complexity ${analysis.complexity ?? 5}`,
  };
}

export function orchestratePmStages(analysis: Partial<PmIssueAnalysis>): PmStagePlan[] {
  const heavy = (analysis.complexity ?? 5) >= 7;
  return [
    { name: "intake", model: "haiku", enabled: true },
    { name: "plan", model: heavy ? "opus" : "sonnet", enabled: true },
    { name: "build", model: "sonnet", enabled: true },
    { name: "test", model: "sonnet", enabled: true },
    { name: "review", model: heavy ? "opus" : "sonnet", enabled: true },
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
