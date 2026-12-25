/** Pure F1 domain logic for `shipwright triage`. */
import type { AssessedIssue } from "./assessed-issue";

export type TriageType =
  "security" | "performance" | "bug" | "refactor" | "docs" | "chore" | "feature";
export type TriageComplexity = AssessedIssue["word"];
export type TriageRisk = AssessedIssue["risk"]["level"];
export type TriageEffort = AssessedIssue["effort"];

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
  readonly source: "heuristic";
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
  | { readonly kind: "label"; readonly issue: string; readonly useAi: boolean }
  | { readonly kind: "prioritize" }
  | { readonly kind: "team"; readonly issue: string }
  | { readonly kind: "batch"; readonly useAi: boolean }
  | { readonly kind: "report" };

const TYPE_WORDS: readonly (readonly [RegExp, TriageType])[] = [
  [/\b(security|vulnerab|cve\b|exploit|breach)/i, "security"],
  [/\b(performance|speed|latency|slow|optimi[sz]e|memory)/i, "performance"],
  [/\b(bugs?\b|broken|crash|errors?\b|fail|regression)/i, "bug"],
  [/\b(refactor|reorgan|rewrite|clean)/i, "refactor"],
  [/\b(docs?\b|documentation|guide|readme|tutorial|howto)/i, "docs"],
  [/\b(chore|maintenance|update|bump|dependenc)/i, "chore"],
];

/**
 * The kind that a label or the title gives, and otherwise the first kind that the words suggest.
 * A security hole that somebody labelled a bug is still a security issue.
 */
export function triageType(kind: string, text: string): TriageType {
  const suggested = TYPE_WORDS.find(([re]) => re.test(text))?.[1] ?? "feature";
  if (kind === "bug" && suggested === "security") return suggested;
  const known = TYPE_WORDS.find(([, type]) => type === kind)?.[1];
  if (known) return known;
  return kind === "feature" ? "feature" : suggested;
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

export function triageIssue(issue: TriageIssue, assessed: AssessedIssue): TriageAnalysis {
  const type = triageType(assessed.kind, `${issue.title}\n${issue.body}`);
  const { word: complexity, effort } = assessed;
  const risk = assessed.risk.level;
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

const TEAM_BY_EFFORT: Readonly<
  Record<TriageEffort, readonly [iterations: number, agents: number]>
> = { xs: [2, 1], s: [5, 2], m: [8, 3], l: [15, 4], xl: [15, 4] };

export function recommendTeam({ effort, route }: AssessedIssue): TriageTeamRecommendation {
  const [max_iterations, agents] = TEAM_BY_EFFORT[effort];
  return {
    pipeline_template: route.template,
    model: route.model,
    max_iterations,
    agents,
    source: "heuristic",
  };
}

/** Risky work first, then what somebody called urgent, then what is quick to do. */
export function prioritizeIssues(analyses: readonly TriageAnalysis[]): PrioritizedIssue[] {
  const impact: Record<TriageRisk, number> = { low: 0, medium: 1, high: 2, critical: 3 };
  const size: Record<TriageEffort, number> = { xs: 1, s: 2, m: 3, l: 4, xl: 5 };
  return analyses
    .map((a) => {
      const urgent = a.existing_labels.some((l) => /(urgent|blocking|critical)/i.test(l));
      const raw = impact[a.risk] * 3 + (urgent ? 1 : 0.5) * 2 - size[a.effort] * 0.5;
      return {
        number: a.issue,
        title: a.title,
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
