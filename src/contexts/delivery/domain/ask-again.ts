import type { AgentFailureKind } from "../../../shared/kernel/ports";

/**
 * How often a checking agent is asked before its check counts as failed. An agent that ran out of time
 * or turns said nothing about the work, so the question goes to a new checker, never to the engineer:
 * there is nothing to repair (ADR-0059).
 */
export const MAX_ASKS = 3;

/** A stopped run, a refused account and a refusal would only repeat themselves. */
const FINAL: readonly AgentFailureKind[] = ["aborted", "auth", "refusal"];

export const mayAskAgain = (asked: number, failure?: AgentFailureKind): boolean =>
  asked < MAX_ASKS && !(failure && FINAL.includes(failure));
