/** Application use case for `shipwright optimize`: it reads runs, proposes one trial, and reads its result. */
import {
  type ModelTrial,
  parseTrial,
  TRIAL_FILE,
  TRIAL_MIN_RUNS,
} from "../../../shared/kernel/model-trial";
import { type PastRun, pastRunsHere } from "../../../shared/kernel/past-runs";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import { analyzeContextEfficiency } from "../domain/context-use";
import {
  OPTIMIZE_HELP,
  proposalLines,
  renderOptimizeReport,
  trialLines,
} from "../domain/optimize-render";
import { makeTrial, proposeTrial, readTrial, runsNeeded, type TrialResult } from "../domain/trial";

export interface OptimizeIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

function reportPath(ws: WorkspaceStore): string {
  const dir = ws.env.OPTIMIZATION_DIR || `${ws.home}/.shipwright/optimization`;
  return `${dir}/last-report.txt`;
}

/** The trial that this repository has committed, read against its runs. Null when there is none. */
async function trialHere(
  ws: WorkspaceStore,
  past: readonly PastRun[],
): Promise<Result<TrialResult | null, string>> {
  const text = await ws.readText(`${ws.cwd}/${TRIAL_FILE}`);
  if (text === null) return ok(null);
  const trial = parseTrial(text);
  return trial.ok ? ok(readTrial(trial.value, past)) : trial;
}

async function handleReport(ws: WorkspaceStore, io: OptimizeIO, save: boolean): Promise<number> {
  const past = await pastRunsHere(ws);
  const trial = await trialHere(ws, past);
  if (!trial.ok) io.err(trial.error);
  const report = renderOptimizeReport(past, trial.ok ? trial.value : null);
  if (save) await ws.writeText(reportPath(ws), report);
  io.out(report);
  return trial.ok ? 0 : 1;
}

async function handleTrial(ws: WorkspaceStore, io: OptimizeIO): Promise<number> {
  const trial = await trialHere(ws, await pastRunsHere(ws));
  if (!trial.ok) {
    io.err(trial.error);
    return 1;
  }
  io.out(
    trial.value
      ? trialLines(trial.value).join("\n")
      : `No trial here: ${TRIAL_FILE} does not exist. Start with: shipwright optimize propose`,
  );
  return 0;
}

function askedTrial(
  args: readonly string[],
  past: readonly PastRun[],
): Result<ModelTrial | null, string> {
  const at = args.indexOf("--runs");
  const runs = at < 0 ? runsNeeded(past) : Number(args[at + 1]);
  if (!Number.isInteger(runs) || runs < TRIAL_MIN_RUNS) {
    return err(`--runs takes a whole number from ${TRIAL_MIN_RUNS} up`);
  }
  const [stage, model] = args.filter((a, i) => !a.startsWith("--") && (at < 0 || i !== at + 1));
  if (!stage && !model) {
    const best = proposeTrial(past);
    return ok(best && { ...best.trial, runs });
  }
  // The same check that a run makes when it reads the file.
  const typed = makeTrial(stage as ModelTrial["stage"], model as ModelTrial["model"], runs);
  const checked = parseTrial(JSON.stringify(typed));
  return checked.ok ? checked : err(checked.error.replace(`${TRIAL_FILE}: `, ""));
}

async function handlePropose(
  args: readonly string[],
  ws: WorkspaceStore,
  io: OptimizeIO,
): Promise<number> {
  const past = await pastRunsHere(ws);
  const asked = askedTrial(args, past);
  if (!asked.ok) {
    io.err(asked.error);
    return 2;
  }
  if (!asked.value) {
    io.out(proposalLines(null).join("\n"));
    return 0;
  }
  const text = `${JSON.stringify(asked.value, null, 2)}\n`;
  if (!args.includes("--write")) {
    io.out(text.trimEnd());
    io.out(`Nothing was written. Add --write to put this into ${TRIAL_FILE}.`);
    return 0;
  }
  if ((await ws.readText(`${ws.cwd}/${TRIAL_FILE}`)) !== null) {
    io.err(`${TRIAL_FILE} already holds a trial. Read it with: shipwright optimize trial`);
    return 1;
  }
  await ws.writeText(`${ws.cwd}/${TRIAL_FILE}`, text);
  io.out(`Wrote ${TRIAL_FILE}. The trial starts when you commit it, and ends when you delete it.`);
  return 0;
}

async function handleQualityIndex(ws: WorkspaceStore, io: OptimizeIO): Promise<number> {
  const last = (await pastRunsHere(ws)).slice(-10);
  if (last.length === 0) {
    io.out("Quality Index: no data (no runs recorded)");
    return 1;
  }
  const shipped = last.filter((run) => run.shipped).length;
  io.out(`Quality Index: ${Math.round((shipped / last.length) * 100)}% (last ${last.length} runs)`);
  return 0;
}

export async function runOptimize(
  args: readonly string[],
  ws: WorkspaceStore,
  io: OptimizeIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(OPTIMIZE_HELP);
    return 0;
  }
  if (sub === "tune" || sub === "report") return handleReport(ws, io, sub === "tune");
  if (sub === "trial") return handleTrial(ws, io);
  if (sub === "propose") return handlePropose(args.slice(1), ws, io);
  if (sub === "quality-index") return handleQualityIndex(ws, io);
  if (sub === "context-efficiency") {
    io.out(JSON.stringify(analyzeContextEfficiency(await ws.runEvents()), null, 2));
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
