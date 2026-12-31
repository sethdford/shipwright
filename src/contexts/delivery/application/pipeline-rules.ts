import type { PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

interface Where {
  readonly ports: Pick<PipelinePorts, "facts">;
  readonly repoRoot: string;
  readonly emit: (line: string) => void;
}

const SAID =
  "The change breaks rules of this repository. Follow them, or say why this change is an exception:";

/**
 * Holds the change against the rules that a person merged, where a rule can be checked without a model
 * (ADR-0101). Returns what the builder has to hear, once: a rule may have an exception, so the second time it is
 * left to the reviewers.
 */
export async function brokenRulesNote(
  state: Pick<PipelineState, "baseBranch" | "selfHealCount">,
  { ports, repoRoot, emit }: Where,
): Promise<string | null> {
  const broken = (await ports.facts?.brokenRules?.(repoRoot, state.baseBranch)) ?? [];
  if (broken.length === 0) return null;
  emit(`  ⚠ The change breaks ${broken.length} of this repository's rules`);
  for (const rule of broken) emit(`    ${rule.split("\n")[0]}`);
  return state.selfHealCount > 0 ? null : [SAID, ...broken.map((r) => `- ${r}`)].join("\n");
}
