import type { PipelineState } from "../domain/pipeline-types";
import type { StageContext } from "./pipeline-stage-intake";

export async function resolvePipelineTestCmd(
  state: PipelineState,
  ctx: StageContext,
): Promise<string> {
  if (ctx.opts.testCmd) return ctx.opts.testCmd;
  const fromTpl = state.templateDefaults.test_cmd;
  const detected = await ctx.ports.git.detectTestCmd(ctx.repoRoot);
  if (detected) return detected;
  return typeof fromTpl === "string" ? fromTpl : "";
}
