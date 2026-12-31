import type { PipelineState } from "../domain/pipeline-types";
import { provenFacts } from "./pipeline-repo-facts";
import type { StageContext } from "./pipeline-stage-intake";

export async function resolvePipelineTestCmd(
  state: PipelineState,
  ctx: StageContext,
): Promise<string> {
  if (ctx.opts.testCmd) return ctx.opts.testCmd;
  // A command that ran here says more than one that the project's files suggest.
  const proven = (await provenFacts(state, ctx))?.testCmd;
  if (proven) return proven;
  const fromTpl = state.templateDefaults.test_cmd;
  const detected = await ctx.ports.git.detectTestCmd(ctx.repoRoot);
  if (detected) return detected;
  return typeof fromTpl === "string" ? fromTpl : "";
}
