import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { toRunEvents } from "../../../shared/kernel/run-history";
import { newRunId } from "../../../shared/kernel/run-id";
import { CANCEL_SIGNAL, goOnSignal } from "../../../shared/kernel/run-signals";
import { type RunSummary, summarizeRuns } from "../../../shared/kernel/run-summary";
import { resolveAcceptance } from "../domain/acceptance-mode";
import {
  parsePipelineStateMarkdown,
  renderDryRun,
  renderNoPipelineHere,
  renderPipelineList,
  renderPipelineShow,
  renderPipelineStatus,
} from "../domain/pipeline-render";
import type { PipelineCommand, PipelineStartOptions, StageId } from "../domain/pipeline-types";
import { unusedSettings } from "../domain/stage-settings";
import type { PipelinePorts } from "../pipeline-ports";
import { templateProblem } from "./pipeline-engines";
import {
  buildInitialState,
  type PipelineRunResult,
  runOrchestrator,
} from "./pipeline-orchestrator";
import { buildResumedState } from "./pipeline-resume";
import { DORA_EVENTS_STREAM } from "./pipeline-run-outcome";
import { joinTrial } from "./pipeline-timeline";

export type { PipelineRunResult };

async function resolveRoot(
  ports: PipelinePorts,
  repoOverride?: string,
): Promise<Result<string, AdapterError>> {
  const dir = repoOverride ?? ports.cwd();
  if (!(await ports.git.isGitRepo(dir))) {
    return err({ kind: "failed", message: `Not a git repository: ${dir}` });
  }
  return ports.git.repoRoot(dir);
}

async function handleStart(
  opts: PipelineStartOptions,
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  if (!opts.goal && !opts.issueNumber) {
    return err({ kind: "failed", message: "Must provide --goal or --issue to start a pipeline." });
  }
  const rootRes = await resolveRoot(ports, opts.repoOverride);
  if (!rootRes.ok) return rootRes;
  const pre = await ports.preflight.check(rootRes.value);
  if (!pre.ok) return pre;
  emit("✓ Pre-flight passed");
  const tplRes = await ports.templates.find(opts.pipelineName, rootRes.value);
  if (!tplRes.ok) return tplRes;
  const problem = templateProblem(tplRes.value.template);
  if (problem) return err({ kind: "failed", message: problem });
  const unused = unusedSettings(tplRes.value.template);
  if (unused.length > 0) {
    emit(`  ⚠ The template sets what the pipeline does not use: ${unused.join(", ")}`);
  }
  if (opts.dryRun) {
    emit(renderDryRun(tplRes.value.template, opts));
    return ok({ exitCode: 0 });
  }
  if (ports.prepareCheckout) emit(await ports.prepareCheckout(rootRes.value));
  const runId = newRunId("pipeline", ports.now());
  const initial = buildInitialState(runId, tplRes.value.template, opts, {}, "");
  const resolved = resolveAcceptance(opts, tplRes.value.template);
  const state = await joinTrial(initial, opts, ports, rootRes.value, emit);
  return runOrchestrator(rootRes.value, tplRes.value.template, resolved, state, ports, emit);
}

async function handleResume(
  opts: PipelineStartOptions,
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const rootRes = await resolveRoot(ports, opts.repoOverride);
  if (!rootRes.ok) return rootRes;
  const md = await ports.artifacts.read(`${rootRes.value}/.claude/pipeline-state.md`);
  if (!md.ok) return err({ kind: "not_found", message: "No pipeline state found to resume." });
  const parsed = parsePipelineStateMarkdown(md.value);
  const tplName = parsed.pipeline || opts.pipelineName;
  let tplRes = await ports.templates.find(tplName, rootRes.value);
  if (!tplRes.ok && tplName !== opts.pipelineName) {
    tplRes = await ports.templates.find(opts.pipelineName, rootRes.value);
  }
  if (!tplRes.ok) return tplRes;
  emit(`▸ Resuming pipeline (${tplName})`);
  if (parsed.runId && parsed.currentStage) {
    // This run goes on here, so a daemon must not start it as well.
    await ports.durability.signals.take(parsed.runId, goOnSignal(parsed.currentStage));
  }
  const mergedOpts: PipelineStartOptions = {
    ...resolveAcceptance(opts, tplRes.value.template),
    goal: opts.goal || parsed.goal || "",
    issueNumber: opts.issueNumber || parsed.issue || "",
  };
  const { template } = tplRes.value;
  const initial = await buildResumedState(rootRes.value, template, mergedOpts, parsed, ports);
  if (!initial.ok) return initial;
  const state = await joinTrial(initial.value, opts, ports, rootRes.value, emit);
  return runOrchestrator(rootRes.value, template, mergedOpts, state, ports, emit);
}

async function handleAbort(
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const rootRes = await resolveRoot(ports);
  if (!rootRes.ok) return rootRes;
  const statePath = `${rootRes.value}/.claude/pipeline-state.md`;
  const md = await ports.artifacts.read(statePath);
  if (!md.ok) return err({ kind: "not_found", message: "No active pipeline state to abort." });
  const parsed = parsePipelineStateMarkdown(md.value);
  if (parsed.runId) {
    const sent = await ports.durability.signals.send({
      runId: parsed.runId,
      name: CANCEL_SIGNAL,
      payload: { at: new Date(ports.now()).toISOString(), reason: "pipeline abort" },
    });
    if (!sent.ok) return err({ kind: "failed", message: sent.error.message });
  }
  const wrote = await ports.artifacts.write(
    statePath,
    md.value.replace(/^status:\s*.*/m, "status: aborted"),
  );
  if (!wrote.ok) return wrote;
  emit("✓ Pipeline aborted.");
  return ok({ exitCode: 0, status: "aborted" });
}

async function handleApprove(
  stage: StageId,
  explicitRunId: string | undefined,
  root: string,
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const md = await ports.artifacts.read(`${root}/.claude/pipeline-state.md`);
  const parsed = md.ok ? parsePipelineStateMarkdown(md.value) : null;
  const runId = explicitRunId ?? parsed?.runId;
  if (!runId) return err({ kind: "not_found", message: "No pipeline run found to approve." });
  const payload = { stage, at: new Date(ports.now()).toISOString() };
  const s1 = await ports.durability.signals.send({ runId, name: `approve:${stage}`, payload });
  if (!s1.ok) return err({ kind: "failed", message: s1.error.message });
  const s2 = await ports.durability.signals.send({ runId, name: goOnSignal(stage), payload });
  if (!s2.ok) return err({ kind: "failed", message: s2.error.message });
  emit(`✓ Approval signal sent for stage ${stage} (run ${runId})`);
  return ok({ exitCode: 0, runId });
}

/** The daemon runs its pipelines in folders of their own, so the newest run may be elsewhere. */
async function newestRun(ports: PipelinePorts): Promise<RunSummary | undefined> {
  const rows = await ports.durability.journal.read(DORA_EVENTS_STREAM);
  if (!rows.ok) return undefined;
  return summarizeRuns(toRunEvents(rows.value.map((row) => ({ ...row, run_id: row.runId })))).at(
    -1,
  );
}

/** Runs any `shipwright pipeline` subcommand backed by `Durability` + fenced GitHub writes. */
export async function runPipelineCommand(
  cmd: PipelineCommand,
  ports: PipelinePorts,
  emit: (line: string) => void,
): Promise<Result<PipelineRunResult, AdapterError>> {
  if (cmd.kind === "start") return handleStart(cmd.options, ports, emit);
  if (cmd.kind === "resume") return handleResume(cmd.options, ports, emit);
  if (cmd.kind === "abort") return handleAbort(ports, emit);
  const rootRes = await resolveRoot(ports);
  const root = rootRes.ok ? rootRes.value : ports.cwd();
  if (cmd.kind === "approve") return handleApprove(cmd.stage, cmd.runId, root, ports, emit);
  if (cmd.kind === "list") {
    const list = await ports.templates.list(root);
    if (!list.ok) return list;
    emit(renderPipelineList(list.value));
    return ok({ exitCode: 0 });
  }
  if (cmd.kind === "show") {
    const found = await ports.templates.find(cmd.name, root);
    if (!found.ok) return found;
    emit(renderPipelineShow(found.value.template));
    return ok({ exitCode: 0 });
  }
  if (cmd.kind === "status") {
    const md = await ports.artifacts.read(`${root}/.claude/pipeline-state.md`);
    if (md.ok) emit(renderPipelineStatus(parsePipelineStateMarkdown(md.value)));
    else emit(renderNoPipelineHere(await newestRun(ports)));
    return ok({ exitCode: 0 });
  }
  return ok({ exitCode: 0 });
}
