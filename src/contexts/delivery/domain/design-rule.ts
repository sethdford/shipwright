import type { PipelineState, StageDefinition } from "./pipeline-types";

/** The teams of `planTeam` that have a planner at most. */
const WITHOUT_ARCHITECT: ReadonlySet<string> = new Set([
  "solo",
  "builder-evaluator",
  "planner-builder-evaluator",
]);

/**
 * A team without an architect makes no design: the plan is enough (ADR-0092, ADR-0095). A template that
 * wants a person to approve the design keeps it, unless this run asks no person.
 */
export function noArchitect({ id, gate }: StageDefinition, state: PipelineState): boolean {
  if (id !== "design" || (gate === "approve" && !state.skipGates)) return false;
  const { route, teamTopology } = state;
  return route?.tier === "xs" || route?.tier === "s" || WITHOUT_ARCHITECT.has(teamTopology);
}
