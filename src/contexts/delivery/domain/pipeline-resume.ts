import type { PipelineState, StageDefinition, StageStatus } from "./pipeline-types";
import { type RouteChoice, WORK_TIERS } from "./team-planner";

/** What finished stages learned and later stages read. Each attempt records its own cost; only the sum of earlier ones is kept. */
const FACT_KEYS = [
  "issueBody",
  "personNotes",
  "issueLabels",
  "routeDecisionId",
  "teamTopology",
  "route",
  "earlierCostUsd",
  "approvedBudgetUsd",
  "prUrl",
  "lastError",
  "lastTestCommand",
  "testsPassed",
  "oldFailures",
  "coverage",
  "reviewApproved",
  "appProofStatus",
  "stewardDone",
  "lockedTestConcern",
  "unaskedChange",
  "lockedTestsReplaced",
  "passedOnRerun",
  "notRechecked",
  "stewardStoppedAt",
] as const;

export type ResumeFacts = Partial<Pick<PipelineState, (typeof FACT_KEYS)[number]>>;

export function pickResumeFacts(state: PipelineState): ResumeFacts {
  const facts = { ...state, earlierCostUsd: (state.earlierCostUsd ?? 0) + state.costUsd };
  return Object.fromEntries(FACT_KEYS.map((k) => [k, facts[k]]).filter(([, v]) => v !== undefined));
}

const isAmount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function isRouteChoice(value: unknown): value is RouteChoice {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<Record<keyof RouteChoice, unknown>>;
  return (
    WORK_TIERS.some((t) => t === r.tier) &&
    Number.isInteger(r.attempts) &&
    isAmount(r.attempts) &&
    isAmount(r.budgetUsd) &&
    (r.sizeOnly === undefined || typeof r.sizeOnly === "boolean")
  );
}

function isFact(key: string, value: unknown): boolean {
  if (key === "issueLabels" || key === "oldFailures" || key === "personNotes") {
    return Array.isArray(value) && value.every((v) => typeof v === "string");
  }
  if (key === "route") return isRouteChoice(value);
  if (key === "earlierCostUsd" || key === "approvedBudgetUsd") return isAmount(value);
  if (key === "testsPassed" || key === "reviewApproved" || key === "stewardDone") {
    return typeof value === "boolean";
  }
  if (key === "appProofStatus") return value === "pass" || value === "fail" || value === "skipped";
  return typeof value === "string";
}

/** Reads facts back from a journal entry; a field of the wrong type is dropped, never trusted. */
export function parseResumeFacts(data: Readonly<Record<string, unknown>>): ResumeFacts {
  return Object.fromEntries(
    FACT_KEYS.filter((k) => isFact(k, data[k])).map((k) => [k, data[k]]),
  ) as ResumeFacts;
}

/** A stage that says "complete" but whose result was lost has to run again. */
function resultLost(stage: string, facts: ResumeFacts): boolean {
  if (stage === "test") return facts.testsPassed !== true;
  if (stage === "review") return facts.reviewApproved !== true;
  if (stage === "pr") return !facts.prUrl;
  if (stage === "steward") return facts.stewardDone !== true;
  return false;
}

/**
 * Stage statuses to resume from. The first stage that failed, was interrupted, never ran or lost its
 * result runs again, and so does everything after it. A stage waiting for approval keeps waiting.
 */
export function resumeStageStatuses(
  stages: readonly StageDefinition[],
  saved: Readonly<Record<string, StageStatus>>,
  facts: ResumeFacts,
): Record<string, StageStatus> {
  const out: Record<string, StageStatus> = {};
  let redo = false;
  for (const { id, enabled } of stages) {
    if (!enabled) continue;
    const was = saved[id] ?? "pending";
    const finished = was === "skipped" || (was === "complete" && !resultLost(id, facts));
    if (!redo && finished) {
      out[id] = was;
      continue;
    }
    out[id] = !redo && was === "waiting_approval" ? was : "pending";
    redo = true;
  }
  return out;
}
