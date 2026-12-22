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

/** Deletes what only the finished run needed. Returns how many files are gone. */
async function removeLeftovers(artDir: string, ports: PipelinePorts): Promise<number> {
  const checkpoints = await ports.artifacts.list(`${artDir}/checkpoints`);
  const leftovers = (checkpoints.ok ? checkpoints.value : [])
    .filter((name) => /-(?:checkpoint|claude-context)\.json$/.test(name))
    .map((name) => `${artDir}/checkpoints/${name}`);
  for (const name of TRANSIENT_FILES) {
    if (await ports.artifacts.exists(`${artDir}/${name}`)) leftovers.push(`${artDir}/${name}`);
  }
  let cleaned = 0;
  for (const path of leftovers) if ((await ports.artifacts.remove(path)).ok) cleaned++;
  return cleaned;
}

/** Clears checkpoints and transient artifacts, then resets state file to idle on completion. */
export async function runPostCompletionCleanup(
  repoRoot: string,
  state: PipelineState,
  startedAt: string,
  logs: readonly string[],
  fence: FenceToken,
  ports: PipelinePorts,
): Promise<void> {
  const cleaned = await removeLeftovers(`${repoRoot}/.claude/pipeline-artifacts`, ports);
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
