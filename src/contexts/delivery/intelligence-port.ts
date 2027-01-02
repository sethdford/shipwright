/** What the pipeline asks the other contexts: routing, briefs, holdouts and the risk of a merge. */
import type { AdapterError, AgentFailureKind } from "../../shared/kernel/ports";
import type { Result } from "../../shared/kernel/result";
import type { WorkTier } from "./domain/team-planner";

export interface PipelineRouteAdvice {
  readonly decisionId: string;
  /** What the run takes over: the team's size (ADR-0060), also attempts and budget, or only a log. */
  readonly applies: "size" | "all" | "nothing";
  readonly tier: WorkTier;
  readonly score: number;
  readonly model: string;
  readonly effort: string;
  readonly attempts: number;
  readonly budgetUsd: number;
  readonly template: string;
  readonly reasons: readonly string[];
}

export interface PipelineRouteOutcome {
  readonly decisionId: string;
  readonly result: "success" | "failure";
  readonly costUsd: number;
  readonly agentFailure?: AgentFailureKind;
}

export interface PipelineMergeRiskSummary {
  readonly probability: number;
  readonly verdict: "pass" | "warn" | "block";
  readonly model: string;
  readonly drivers: readonly string[];
}

export interface DecomposedTaskSpec {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly dependsOn: readonly string[];
  readonly ownedPaths?: readonly string[];
}

export interface PipelineHoldoutOutcome {
  readonly passed: boolean;
  readonly totalCases: number;
  readonly passedCases: number;
  readonly output: string;
}

export interface PipelineFactoryEvalOutcome {
  readonly verdict: "promote" | "hold" | "regress";
  readonly blocking: boolean;
  readonly summary: string;
  readonly markdown: string;
}

export interface PipelineIntelligencePort {
  gateUntrusted(
    texts: readonly string[],
    labels: readonly string[],
  ): { readonly allowed: boolean; readonly reason?: string };
  routeWork?(input: {
    readonly repoRoot: string;
    readonly title: string;
    readonly body: string;
    readonly labels: readonly string[];
    readonly issueNumber?: number;
  }): Promise<Result<PipelineRouteAdvice, AdapterError>>;
  /** The name under which the history keeps this repository's runs. */
  repoName?(repoRoot: string): Promise<string>;
  /** How `seconds` compares with what the stage took in earlier runs; null while there are few. */
  stagePace?(
    repoRoot: string,
    stage: string,
    seconds: number,
  ): Promise<{
    readonly level: "normal" | "warning" | "critical";
    readonly usualSeconds: number;
  } | null>;
  recordRouteOutcome?(outcome: PipelineRouteOutcome): Promise<void>;
  loadGovernanceBrief?(repoRoot: string, baseBranch: string): Promise<string>;
  loadRepoBrief?(repoRoot: string, query: string): Promise<string>;
  selectFastTestCmd?(repoRoot: string, baseBranch: string): Promise<string | undefined>;
  /** Subtasks to build apart: the ones a person wrote or, when `kept`, the ones `decompose` kept. */
  loadDecomposedDag?(
    repoRoot: string,
    issueNumber: string,
    kept: boolean,
  ): Promise<readonly DecomposedTaskSpec[]>;
  loadSubtaskPlan?(repoRoot: string, issueNumber: string): Promise<string>;
  verifyHiddenHoldouts?(repoRoot: string, issueId: string): Promise<PipelineHoldoutOutcome | null>;
  evaluateFactoryGate?(repoRoot: string): Promise<PipelineFactoryEvalOutcome | null>;
  scoreMergeRisk?(input: {
    readonly repoRoot: string;
    readonly baseBranch: string;
    readonly title: string;
    readonly body: string;
    readonly ownTestsPass: boolean;
  }): Promise<PipelineMergeRiskSummary | null>;
  sha256?(text: string): string;
}
