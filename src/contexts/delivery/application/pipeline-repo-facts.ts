import type { PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import type { ProvenFacts } from "../repo-facts-port";

interface Where {
  readonly ports: Pick<PipelinePorts, "facts">;
  readonly repoRoot: string;
}

/** What was proven to work on the base branch. A run without facts goes on as before. */
export const provenFacts = async (
  state: Pick<PipelineState, "baseBranch">,
  { ports, repoRoot }: Where,
): Promise<ProvenFacts | null> => (await ports.facts?.proven(repoRoot, state.baseBranch)) ?? null;
