import type { FenceToken } from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { newRunId } from "../../../shared/kernel/run-id";
import { PIPELINE_FACTS_EVENT } from "../../../shared/kernel/run-signals";
import type { ParsedPipelineState } from "../domain/pipeline-render";
import {
  parseResumeFacts,
  pickResumeFacts,
  type ResumeFacts,
  resumeStageStatuses,
} from "../domain/pipeline-resume";
import type {
  PipelineStartOptions,
  PipelineState,
  PipelineTemplate,
} from "../domain/pipeline-types";
import type { PipelinePorts } from "../pipeline-ports";
import { buildInitialState } from "./pipeline-stage-intake";

/** Journals what the finished stages learned, so a resumed run does not start without it. */
export async function recordResumeFacts(
  state: PipelineState,
  fence: FenceToken,
  ports: PipelinePorts,
): Promise<void> {
  await ports.durability.journal.append(fence, {
    type: PIPELINE_FACTS_EVENT,
    at: new Date(ports.now()).toISOString(),
    data: pickResumeFacts(state),
  });
}

async function loadResumeFacts(runId: string, ports: PipelinePorts): Promise<ResumeFacts> {
  const entries = await ports.durability.journal.read(runId);
  if (!entries.ok) return {};
  const last = entries.value.filter((e) => e.type === PIPELINE_FACTS_EVENT).at(-1);
  return last ? parseResumeFacts(last.data) : {};
}

/** Stages work on the checkout, so a resumed run must be on the branch it left. */
async function ensureBranch(
  root: string,
  branch: string,
  ports: PipelinePorts,
): Promise<Result<void, AdapterError>> {
  if (!branch) return ok(undefined);
  const current = await ports.git.currentBranch(root);
  if (current.ok && current.value === branch) return ok(undefined);
  const switched = await ports.git.checkoutBranch(root, branch);
  if (switched.ok) return ok(undefined);
  return err({
    kind: "failed",
    message: `cannot resume: checkout of ${branch} failed (${switched.error.message})`,
  });
}

/** The state a resumed run starts from: finished stages kept, the interrupted one and later redone. */
export async function buildResumedState(
  root: string,
  template: PipelineTemplate,
  opts: PipelineStartOptions,
  parsed: ParsedPipelineState,
  ports: PipelinePorts,
): Promise<Result<PipelineState, AdapterError>> {
  const facts = parsed.runId ? await loadResumeFacts(parsed.runId, ports) : {};
  const statuses = resumeStageStatuses(template.stages, parsed.stages, facts);
  if (statuses.intake === "complete") {
    const branch = await ensureBranch(root, parsed.branch ?? "", ports);
    if (!branch.ok) return branch;
  }
  const runId = parsed.runId ?? newRunId("pipeline", ports.now());
  const fresh = buildInitialState(runId, template, opts, statuses, parsed.branch ?? "");
  const issueLabels = [...new Set([...(facts.issueLabels ?? []), ...fresh.issueLabels])];
  return ok({ ...fresh, ...facts, issueLabels });
}
