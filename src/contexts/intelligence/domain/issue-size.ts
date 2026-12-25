import { difficultyPrior, speaksForSmall } from "./difficulty";
import { extractFeatures, type IssueKind, type IssueText, type Tier } from "./features";
import { type IssueRisk, riskOfIssue } from "./issue-risk";
import { ROUTING_V1, type Route } from "./routes";

/**
 * The one answer to "how big is this issue?" (ADR-0069). The router, `triage`, `pm`,
 * `intelligence` and the daemon's queue all ask here, so they cannot disagree about an issue. The
 * score itself is the router's (difficulty.ts), the only one measured against merged work
 * (ADR-0060).
 */

export type Effort = "xs" | "s" | "m" | "l" | "xl";
export type ComplexityWord = "trivial" | "simple" | "moderate" | "complex" | "epic";

/** One size on every scale that a command prints. */
export interface SizeScale {
  readonly effort: Effort;
  readonly word: ComplexityWord;
  /** 1 to 10, on the scale that `--complexity` and the team planner use. */
  readonly points: number;
}

export const SIZE_SCALE: Readonly<Record<Tier, SizeScale>> = {
  trivial: { effort: "xs", word: "trivial", points: 1 },
  small: { effort: "s", word: "simple", points: 3 },
  medium: { effort: "m", word: "moderate", points: 5 },
  large: { effort: "l", word: "complex", points: 7 },
  xl: { effort: "xl", word: "epic", points: 9 },
};

/** The tier of a complexity from 1 to 10. */
export function tierFromPoints(points: number): Tier {
  if (points >= 9) return "xl";
  if (points >= 7) return "large";
  if (points >= 4) return "medium";
  return points >= 2 ? "small" : "trivial";
}

export interface IssueAssessment extends SizeScale {
  readonly tier: Tier;
  readonly kind: IssueKind;
  /** The router's 0-100 difficulty. */
  readonly score: number;
  readonly reasons: readonly string[];
  /** Distinct files that the issue names. */
  readonly files: number;
  readonly risk: IssueRisk;
  /** The route for this size; a risky issue gets the template with every check. */
  readonly route: Route;
}

/** A small tier holds only when something in the issue speaks for it; otherwise it is medium. */
export function settledTier(tier: Tier, features: Parameters<typeof speaksForSmall>[0]): Tier {
  const smaller = tier === "trivial" || tier === "small";
  return smaller && !speaksForSmall(features) ? "medium" : tier;
}

function routeFor(tier: Tier, { level }: IssueRisk): Route {
  const route = ROUTING_V1[tier];
  return level === "high" || level === "critical" ? { ...route, template: "full" } : route;
}

export function assessIssue(issue: IssueText): IssueAssessment {
  const features = extractFeatures(issue);
  const prior = difficultyPrior(features);
  const tier = settledTier(prior.tier, features);
  const risk = riskOfIssue(issue);
  return {
    ...SIZE_SCALE[tier],
    tier,
    kind: features.kind,
    score: prior.score,
    reasons:
      tier === prior.tier
        ? prior.reasons
        : [...prior.reasons, "nothing in the issue says that it is small, so it counts as medium"],
    files: features.paths,
    risk,
    route: routeFor(tier, risk),
  };
}
