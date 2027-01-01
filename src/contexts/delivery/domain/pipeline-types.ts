import type { AgentFailureKind } from "../../../shared/kernel/ports";
import type { RouteChoice } from "./team-planner";

/** ADR-0015: `enforce` blocks, `warn` only reports, `off` writes and runs no acceptance tests. */
export type AcceptanceMode = "enforce" | "warn" | "off";

import type { TrialArm } from "../../../shared/kernel/model-trial";

export type StageId =
  | "intake"
  | "spec_generation"
  | "plan"
  | "design"
  | "build"
  | "test"
  | "review"
  | "spec_verification"
  | "compound_quality"
  | "audit"
  | "proof"
  | "pr"
  | "steward"
  | "merge"
  | "deploy"
  | "validate"
  | "monitor";

export type StageGate = "auto" | "approve" | "skip";

export type StageStatus =
  "pending" | "running" | "complete" | "skipped" | "failed" | "waiting_approval";

export type PipelineStatus =
  | "pending"
  | "running"
  | "waiting_approval"
  | "complete"
  | "failed"
  | "aborted"
  | "interrupted"
  | "idle";

export interface StageDefinition {
  readonly id: StageId;
  readonly enabled: boolean;
  readonly gate: StageGate;
  readonly config: Readonly<Record<string, unknown>>;
}

export interface PipelineTemplate {
  readonly name: string;
  readonly description: string;
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly stages: readonly StageDefinition[];
  readonly tdd?: boolean;
  readonly acceptance?: { readonly mode?: AcceptanceMode; readonly command?: readonly string[] };
}

export interface PipelineStartOptions {
  readonly goal: string;
  readonly issueNumber: string;
  readonly repoOverride?: string;
  readonly pipelineName: string;
  readonly testCmd: string;
  readonly model: string;
  readonly fallbackModel: string;
  readonly effort?: string;
  readonly agents: number;
  readonly skipGates: boolean;
  readonly headless: boolean;
  readonly baseBranch: string;
  readonly reviewers: string;
  readonly labels: string;
  readonly noGithub: boolean;
  readonly noGithubLabel: boolean;
  readonly ciMode: boolean;
  readonly ignoreBudget: boolean;
  readonly dryRun: boolean;
  readonly completedStages: readonly string[];
  readonly maxIterations?: number;
  readonly maxRestarts?: number;
  readonly fastTestCmd: string;
  readonly selfHealRetries: number;
  readonly worktree: boolean;
  readonly worktreeName: string;
  readonly detach?: boolean;
  /** Build the subtasks that `decompose` kept for the issue side by side. */
  readonly parallel?: boolean;
  readonly slackWebhook: string;
  readonly tdd: boolean;
  /** From `--acceptance`, `--tdd` or `SW_ACCEPTANCE`; unset until the template is known. */
  readonly acceptanceMode?: AcceptanceMode;
  readonly acceptanceCommand?: readonly string[];
  readonly complexity: number;
}

export type PipelineCommand =
  | { readonly kind: "help" }
  | { readonly kind: "list" }
  | { readonly kind: "show"; readonly name: string }
  | { readonly kind: "status" }
  | { readonly kind: "abort" }
  | { readonly kind: "approve"; readonly stage: StageId; readonly runId?: string }
  | {
      /** To the waiting run of an issue, from any folder. */
      readonly kind: "answer";
      readonly answer: "approve" | "reject";
      readonly issue: string;
      readonly stage?: StageId;
      readonly text?: string;
    }
  | { readonly kind: "message"; readonly issue: string; readonly text: string }
  | { readonly kind: "resume"; readonly options: PipelineStartOptions }
  | { readonly kind: "start"; readonly options: PipelineStartOptions };

/** A failed gate that a build is asked to repair; `fix` and `files` say what that build did. */
export interface OpenFailure {
  readonly stage: StageId;
  readonly error: string;
  readonly fix?: string;
  readonly files?: readonly string[];
}

export interface PipelineState {
  readonly runId: string;
  readonly templateName: string;
  readonly templateVersion: number;
  readonly domainVersion: number;
  readonly goal: string;
  readonly issueBody: string;
  /** What a person told this run while it worked, oldest first. */
  readonly personNotes?: readonly string[];
  readonly issueNumber: string;
  readonly issueLabels: readonly string[];
  readonly complexity: number;
  readonly routeDecisionId: string;
  readonly teamTopology: string;
  /** The model trial that this run is part of, and its side (ADR-0103). */
  readonly trial?: {
    readonly id: string;
    readonly arm: TrialArm;
    readonly stage: StageId;
    readonly model: string;
  };
  /** The router's choice for this run; absent when the router only watches (shadow mode, ADR-0014). */
  readonly route?: RouteChoice;
  readonly templateDefaults: Readonly<Record<string, unknown>>;
  readonly branch: string;
  readonly baseBranch: string;
  readonly status: PipelineStatus;
  readonly currentStage: StageId | "";
  readonly stages: readonly StageDefinition[];
  readonly stageStatuses: Readonly<Record<string, StageStatus>>;
  readonly skipGates: boolean;
  readonly selfHealCount: number;
  readonly maxSelfHeal: number;
  readonly backtrackCount: number;
  readonly maxBacktracks: number;
  readonly reassessmentSkips: readonly string[];
  readonly prUrl: string;
  readonly lastError: string;
  readonly lastTestCommand: string;
  /** The tests pass, apart from `oldFailures`. */
  readonly testsPassed: boolean;
  /** Failing tests that fail on the base branch too, or pass by themselves: they do not block, and the PR names them. */
  readonly oldFailures?: readonly string[];
  /** Coverage against the template's limit, for the PR. */
  readonly coverage?: string;
  readonly reviewApproved: boolean;
  readonly appProofStatus: "pass" | "fail" | "skipped";
  /** The steward saw the PR green (all checks passed, nothing left to answer); `merge` requires it. */
  readonly stewardDone?: boolean;
  /** The merge stage merged the PR and GitHub then showed it merged. */
  readonly mergeConfirmed?: boolean;
  /** A reviewer's finding that a locked acceptance test is wrong, or a gap in them that stayed open. The PR then waits. */
  readonly lockedTestConcern?: string;
  /** What the change does and nobody asked for, after the engineer was told once. The PR then waits. */
  readonly unaskedChange?: string;
  /** Why the locked acceptance tests were replaced after the engineer's objection. The PR then waits too. */
  readonly lockedTestsReplaced?: string;
  /** Checks that failed, got no change, and passed when run again. The PR then waits for a person. */
  readonly passedOnRerun?: string;
  /** Why a PR that the steward changed got no new clearance (ADR-0087). It then waits for a person. */
  readonly notRechecked?: string;
  /** The commit where a steward pass stopped after it wrote down what it was asked to change (ADR-0089). */
  readonly stewardStoppedAt?: string;
  /** The stage a person approved with `pipeline approve`. `--skip-gates` never sets it. */
  readonly approvedStage?: StageId;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** What earlier attempts of this run cost; `costUsd` counts only this attempt. */
  readonly earlierCostUsd?: number;
  /** What a person let the run spend in all, after it had spent its planned budget. */
  readonly approvedBudgetUsd?: number;
  /** Why the last failed stage's agent call failed, when that is what failed it. */
  readonly agentFailure?: AgentFailureKind;
  readonly openFailure?: OpenFailure;
}

export type PipelineEvent =
  | { readonly type: "start" }
  | {
      readonly type: "stage_succeeded";
      readonly stage: StageId;
      readonly updates?: Partial<PipelineState>;
    }
  | {
      readonly type: "stage_failed";
      readonly stage: StageId;
      readonly error: string;
      /** The stage found nothing wrong with the build, so another build is no repair. */
      readonly nothingToRepair?: boolean;
    }
  | { readonly type: "stage_needs_approval"; readonly stage: StageId }
  | { readonly type: "signal_approved"; readonly stage: StageId }
  | { readonly type: "signal_cancelled"; readonly reason?: string };

export type PipelineEffect =
  | { readonly type: "run_stage"; readonly stage: StageId }
  | { readonly type: "skip_stage"; readonly stage: StageId; readonly reason: string }
  | { readonly type: "await_signal"; readonly stage: StageId; readonly signalName: string }
  | { readonly type: "self_heal"; readonly cycle: number; readonly error: string }
  | { readonly type: "finish"; readonly status: "complete" | "failed" | "aborted" };
