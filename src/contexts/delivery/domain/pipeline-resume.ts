import type { PipelineState, StageDefinition, StageStatus } from "./pipeline-types";

/** What finished stages learned and later stages read. Costs stay out: each attempt records its own. */
const FACT_KEYS = [
  "issueBody",
  "issueLabels",
  "routeDecisionId",
  "teamTopology",
  "prUrl",
  "lastError",
  "lastTestCommand",
  "testsPassed",
  "reviewApproved",
  "appProofStatus",
  "stewardDone",
] as const;

export type ResumeFacts = Partial<Pick<PipelineState, (typeof FACT_KEYS)[number]>>;

export function pickResumeFacts(state: PipelineState): ResumeFacts {
  return Object.fromEntries(FACT_KEYS.map((k) => [k, state[k]]).filter(([, v]) => v !== undefined));
}

function isFact(key: string, value: unknown): boolean {
  if (key === "issueLabels") {
    return Array.isArray(value) && value.every((v) => typeof v === "string");
  }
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
