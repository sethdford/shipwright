/** Where `pipeline start` and `resume` work: another folder, a checkout of their own, the background. */
import type { AdapterError } from "../../../shared/kernel/ports";
import { ok, type Result } from "../../../shared/kernel/result";
import type { PipelineCommand, PipelineStartOptions } from "../domain/pipeline-types";
import type { PipelinePlacePort } from "../pipeline-place-port";
import type { PipelineRunResult } from "./pipeline-orchestrator";

type RunCommand = Extract<PipelineCommand, { readonly kind: "start" | "resume" }>;
type Emit = (line: string) => void;

const nameOf = (opts: PipelineStartOptions, now: number): string =>
  opts.worktreeName || (opts.issueNumber ? `issue-${opts.issueNumber}` : `run-${now}`);

const DETACH = new Set(["--detach", "-d", "--foreground", "-f"]);

async function sendToBackground(
  args: readonly string[],
  opts: PipelineStartOptions,
  place: PipelinePlacePort,
  now: number,
  emit: Emit,
): Promise<Result<PipelineRunResult, AdapterError>> {
  const again = args.filter((arg) => !DETACH.has(arg));
  const { pid, logPath } = await place.inBackground(
    ["pipeline", ...again],
    `pipeline-${nameOf(opts, now)}`,
  );
  emit(`✓ The pipeline runs in the background (pid ${pid})`);
  emit(`  Log: ${logPath}`);
  return ok({ exitCode: 0 });
}

/**
 * Goes where the run should work and runs it there. A checkout made for the run is deleted once the
 * run is complete, and stays when a person may have to look at it or go on.
 */
export async function runInPlace(
  cmd: RunCommand,
  args: readonly string[],
  place: PipelinePlacePort,
  run: (cmd: RunCommand) => Promise<Result<PipelineRunResult, AdapterError>>,
  emit: Emit,
  now = Date.now(),
): Promise<Result<PipelineRunResult, AdapterError>> {
  const { repoOverride, ...opts } = cmd.options;
  if (opts.detach && !opts.dryRun) return sendToBackground(args, opts, place, now, emit);
  if (repoOverride) {
    const entered = place.enter(repoOverride);
    if (!entered.ok) return entered;
  }
  const here: RunCommand = { ...cmd, options: opts };
  if (!opts.worktree || opts.dryRun || cmd.kind === "resume") return run(here);
  const made = await place.ownCheckout(nameOf(opts, now));
  if (!made.ok) return made;
  const { path, packages, remove } = made.value;
  emit(`✓ Working in a checkout of its own: ${path}`);
  if (packages) emit(packages);
  const res = await run(here);
  if (res.ok && res.value.status === "complete") {
    const removed = await remove();
    if (!removed.ok) emit(`⚠ ${path} could not be deleted: ${removed.error.message}`);
    return res;
  }
  emit(`  The checkout stays: ${path}. Approve or resume the run in that folder`);
  return res;
}

export const NO_RESTARTS =
  "--max-restarts has no effect: a build that needs more rounds is extended by itself";

/** Options that older scripts still pass, and why nothing comes of them. */
export function optionsWithoutEffect(opts: PipelineStartOptions): readonly string[] {
  const notes: string[] = [];
  if (opts.ignoreBudget) notes.push("--ignore-budget has no effect: the budget always holds");
  if (opts.maxRestarts !== undefined) notes.push(NO_RESTARTS);
  return notes;
}
