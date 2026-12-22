import type { FenceToken } from "../../../shared/kernel/durability";
import { renderPipelineStateMarkdown } from "../domain/pipeline-render";
import type { PipelineState } from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";

const TRANSIENT_FILES = [
  "classified-findings.json",
  "reassessment.json",
  "skip-stage.txt",
  "human-message.txt",
] as const;

/** Clears checkpoints and transient artifacts, then resets state file to idle on completion. */
export async function runPostCompletionCleanup(
  repoRoot: string,
  state: PipelineState,
  startedAt: string,
  logs: readonly string[],
  fence: FenceToken,
  ports: PipelinePorts,
): Promise<void> {
  const artDir = `${repoRoot}/.claude/pipeline-artifacts`;
  let cleaned = 0;
  const cpList = await ports.artifacts.list(`${artDir}/checkpoints`);
  if (cpList.ok) {
    for (const name of cpList.value) {
      if (name.endsWith("-checkpoint.json") || name.endsWith("-claude-context.json")) {
        const rm = await ports.artifacts.remove(`${artDir}/checkpoints/${name}`);
        if (rm.ok) cleaned++;
      }
    }
  }
  for (const name of TRANSIENT_FILES) {
    const p = `${artDir}/${name}`;
    if (await ports.artifacts.exists(p)) {
      const rm = await ports.artifacts.remove(p);
      if (rm.ok) cleaned++;
    }
  }
  const idleState: PipelineState = { ...state, status: "idle" };
  const nowIso = new Date(ports.now()).toISOString();
  await ports.artifacts.write(
    `${repoRoot}/.claude/pipeline-state.md`,
    renderPipelineStateMarkdown(idleState, startedAt, nowIso, logs),
  );
  if (cleaned > 0) {
    await ports.durability.journal.append(fence, {
      type: "pipeline.cleanup",
      at: nowIso,
      data: { cleaned },
    });
  }
}
