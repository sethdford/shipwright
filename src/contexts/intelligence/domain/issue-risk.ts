import type { IssueText } from "./features";

/**
 * How costly a wrong change would be, from the words of an issue. This is the only risk score:
 * `predict risk`, `triage`, `pm` and `intelligence` all read it (ADR-0069). It says nothing about
 * how much work the issue is; `issue-size.ts` does that.
 */

export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface IssueRisk {
  readonly risk_score: number;
  readonly level: RiskLevel;
  readonly factors: readonly string[];
}

const BASE = 20;

/** Words count from their start, so "trace" is no race and "block" is no lock. */
const RULES: readonly (readonly [RegExp, number, string])[] = [
  [/\b(migrat|schema|database)/i, 25, "database-schema"],
  [/\b(o?auth(?!or)|security|crypto|encrypt|token|secret|credential)/i, 25, "security-sensitive"],
  [/\b(vulnerab|exploit|cve\b|breach|leaked)/i, 25, "known-vulnerability"],
  [/\b(refactor|rewrite|architecture|distributed)/i, 20, "high-complexity"],
  [/\b(concurren|race condition|races?\b|lock(s|ed|ing)?\b|deadlock)/i, 20, "concurrency-risk"],
  [/\b(deploy|production|rollback)/i, 15, "production-blast-radius"],
  [/\b(breaking change|deprecat|backwards? compat)/i, 15, "breaks-users"],
];

function levelFor(score: number): RiskLevel {
  if (score >= 75) return "critical";
  if (score >= 50) return "high";
  if (score >= 30) return "medium";
  return "low";
}

export function assessRisk(text: string): IssueRisk {
  const hits = RULES.filter(([re]) => re.test(text));
  const score = Math.min(
    100,
    hits.reduce((sum, [, points]) => sum + points, BASE),
  );
  return { risk_score: score, level: levelFor(score), factors: hits.map(([, , name]) => name) };
}

/** Plain labels such as `auth` count. `risk:high` and its like are answers, not words of the issue. */
export function riskOfIssue({ title, body, labels }: IssueText): IssueRisk {
  const plain = labels.filter((label) => !/[:/]/.test(label));
  return assessRisk([title, body, ...plain].join("\n"));
}
