/** Pure F1 domain logic for `shipwright triage`. */

export type TriageType =
  "security" | "performance" | "bug" | "refactor" | "docs" | "chore" | "feature";
export type TriageComplexity = "trivial" | "simple" | "moderate" | "complex" | "epic";
export type TriageRisk = "low" | "medium" | "high" | "critical";
export type TriageEffort = "xs" | "s" | "m" | "l" | "xl";

export interface TriageIssue {
  readonly number: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}

export interface TriageAnalysis {
  readonly issue: string;
  readonly title: string;
  readonly type: TriageType;
  readonly complexity: TriageComplexity;
  readonly risk: TriageRisk;
  readonly effort: TriageEffort;
  readonly suggested_labels: readonly string[];
  readonly existing_labels: readonly string[];
}

export interface TriageTeamRecommendation {
  readonly pipeline_template: string;
  readonly model: string;
  readonly max_iterations: number;
  readonly agents: number;
  readonly source: "recruit" | "heuristic";
}

export interface PrioritizedIssue {
  readonly number: string;
  readonly title: string;
  readonly type: TriageType;
  readonly complexity: TriageComplexity;
  readonly risk: TriageRisk;
  readonly score: number;
}

export interface TriageReportSummary {
  readonly byType: Readonly<Record<string, number>>;
  readonly byComplexity: Readonly<Record<string, number>>;
  readonly byPriority: Readonly<Record<string, number>>;
}

export type TriageCommandRequest =
  | { readonly kind: "help" }
  | {
      readonly kind: "analyze";
      readonly issue: string;
      readonly useAi: boolean;
      readonly text?: string;
    }
  | { readonly kind: "label"; readonly issue: string }
  | { readonly kind: "prioritize" }
  | { readonly kind: "team"; readonly issue: string }
  | { readonly kind: "batch" }
  | { readonly kind: "report" };

export function analyzeType(body: string): TriageType {
  const lower = body.toLowerCase();
  if (/(security|vulnerability|cve|exploit|breach)/.test(lower)) return "security";
  if (/(performance|speed|latency|slow|optimize|memory)/.test(lower)) return "performance";
  if (/(bug|broken|crash|error|fail|issue)/.test(lower)) return "bug";
  if (/(refactor|reorgan|rewrite|clean|improve)/.test(lower)) return "refactor";
  if (/(doc|guide|readme|tutorial|howto)/.test(lower)) return "docs";
  if (/(chore|maintain|update|bump|dependencies)/.test(lower)) return "chore";
  return "feature";
}

export function analyzeComplexity(body: string): TriageComplexity {
  let score = 0;
  const lines = body.split("\n").length;
  if (lines > 50) score += 2;
  else if (lines > 20) score += 1;
  const lower = body.toLowerCase();
  if (/(epic|major|rewrite|redesign|architecture)/.test(lower)) score += 3;
  else if (/(multiple|several|cascade|dependencies|breaking)/.test(lower)) score += 2;
  if (/(test|spec|coverage|validation)/.test(lower)) score += 1;
  if (score === 0) return "trivial";
  if (score === 1) return "simple";
  if (score <= 3) return "moderate";
  if (score <= 5) return "complex";
  return "epic";
}

export function analyzeRisk(body: string): TriageRisk {
  let score = 0;
  const lower = body.toLowerCase();
  if (/(security|vulnerability|exploit|critical)/.test(lower)) score += 3;
  else if (/(breaking|migration|deprecat)/.test(lower)) score += 2;
  else if (/(production|staging|database)/.test(lower)) score += 1;
  if (/(infrastructure|deploy|release)/.test(lower)) score += 1;
  if (score === 0) return "low";
  if (score <= 2) return "medium";
  if (score === 3) return "high";
  return "critical";
}

export function analyzeEffort(complexity: TriageComplexity, risk: TriageRisk): TriageEffort {
  if (complexity === "trivial" && risk === "low") return "xs";
  if (complexity === "trivial" || (complexity === "simple" && risk === "low")) return "s";
  if (
    (complexity === "simple" && risk === "medium") ||
    (complexity === "moderate" && risk === "low")
  )
    return "m";
  if (complexity === "moderate" || (complexity === "complex" && risk === "low")) return "l";
  if (complexity === "complex" || complexity === "epic") return "xl";
  return "m";
}

function priorityFor(risk: TriageRisk) {
  if (risk === "critical") return "urgent";
  if (risk === "high") return "high";
  if (risk === "medium") return "medium";
  return "low";
}

export function suggestLabels(
  type: TriageType,
  complexity: TriageComplexity,
  risk: TriageRisk,
  effort: TriageEffort,
): string[] {
  const priority = priorityFor(risk);
  return [
    `type:${type}`,
    `complexity:${complexity}`,
    `priority:${priority}`,
    `effort:${effort}`,
    `risk:${risk}`,
  ];
}

export function analyzeIssue(issue: TriageIssue): TriageAnalysis {
  const combined = `${issue.title} ${issue.body}`.trim();
  const type = analyzeType(combined);
  const complexity = analyzeComplexity(combined);
  const risk = analyzeRisk(combined);
  const effort = analyzeEffort(complexity, risk);
  return {
    issue: issue.number,
    title: issue.title,
    type,
    complexity,
    risk,
    effort,
    suggested_labels: suggestLabels(type, complexity, risk, effort),
    existing_labels: [...issue.labels],
  };
}

export function recommendTeamHeuristic(
  complexity: TriageComplexity,
  risk: TriageRisk,
): TriageTeamRecommendation {
  const mk = (
    pipeline_template: string,
    model: string,
    max_iterations: number,
    agents: number,
  ): TriageTeamRecommendation => ({
    pipeline_template,
    model,
    max_iterations,
    agents,
    source: "heuristic",
  });
  if ((complexity === "trivial" || complexity === "simple") && risk === "low") {
    return mk("fast", "haiku", 2, 1);
  }
  if (
    (complexity === "simple" && risk !== "low") ||
    (complexity === "moderate" && risk === "low")
  ) {
    return mk("standard", "sonnet", 5, 2);
  }
  if (complexity === "moderate" || (complexity === "complex" && risk === "low")) {
    return mk("standard", "sonnet", 8, 3);
  }
  return mk("full", "opus", 15, 4);
}

export function prioritizeIssues(issues: readonly TriageIssue[]): PrioritizedIssue[] {
  const impactMap: Record<TriageRisk, number> = { low: 0, medium: 1, high: 2, critical: 3 };
  const effortMap: Record<TriageComplexity, number> = {
    trivial: 1,
    simple: 2,
    moderate: 3,
    complex: 4,
    epic: 5,
  };
  return issues
    .map((issue) => {
      const a = analyzeIssue(issue);
      const urgent = issue.labels.some((l) => /(urgent|blocking|critical)/i.test(l));
      const raw = impactMap[a.risk] * 3 + (urgent ? 1 : 0.5) * 2 - effortMap[a.complexity] * 0.5;
      return {
        number: issue.number,
        title: issue.title,
        type: a.type,
        complexity: a.complexity,
        risk: a.risk,
        score: Number(raw.toFixed(1)),
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function summarizeTriageReport(issues: readonly TriageIssue[]): TriageReportSummary {
  const byType: Record<string, number> = {};
  const byComplexity: Record<string, number> = {};
  const byPriority: Record<string, number> = {};
  for (const issue of issues) {
    const joined = issue.labels.join(",");
    const t = /type:([a-z-]+)/.exec(joined)?.[1] ?? "unknown";
    const c = /complexity:([a-z-]+)/.exec(joined)?.[1] ?? "unknown";
    const p = /priority:([a-z-]+)/.exec(joined)?.[1] ?? "unknown";
    byType[t] = (byType[t] ?? 0) + 1;
    byComplexity[c] = (byComplexity[c] ?? 0) + 1;
    byPriority[p] = (byPriority[p] ?? 0) + 1;
  }
  return { byType, byComplexity, byPriority };
}
