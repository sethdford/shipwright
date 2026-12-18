import type { WorkspaceStore } from "../../../shared/kernel/ports";

export interface InstrumentIO {
  out(line: string): void;
  err(line: string): void;
}

interface ActiveRun {
  run_id: string;
  issue: string;
  started_at: string;
  stages: Record<string, { started_at?: string; ended_at?: string; result?: string }>;
  metrics: Array<{ stage: string; metric: string; value: number | string; ts: string }>;
}

const HELP_TEXT = [
  "shipwright instrument v4.1.0 — Pipeline instrumentation & telemetry recorder",
  "",
  "USAGE: shipwright instrument <command> [options]",
  "",
  "COMMANDS:",
  "  start --run-id <id> [--issue <n>]                             Start an instrumented run",
  "  record --run-id <id> --stage <s> --metric <m> --value <v>     Record a metric sample",
  "  stage-start --run-id <id> --stage <s>                         Mark stage start",
  "  stage-end --run-id <id> --stage <s> --result <r>              Mark stage completion",
  "  finish --run-id <id> --result <r>                             Finalize run to JSONL",
  "  trends                                                        Analyze completed runs",
  "  export                                                        Export completed runs",
  "  help                                                          Show this help message",
].join("\n");

function flagVal(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

async function appendLine(ws: WorkspaceStore, path: string, line: string): Promise<void> {
  const existing = (await ws.readText(path)) ?? "";
  await ws.writeText(path, `${existing}${line}\n`);
}

async function emitEvent(ws: WorkspaceStore, payload: Record<string, unknown>): Promise<void> {
  const ev = { ts: new Date().toISOString(), ts_epoch: Math.floor(Date.now() / 1000), ...payload };
  await appendLine(ws, `${ws.home}/.shipwright/events.jsonl`, JSON.stringify(ev));
}

async function loadActiveRun(ws: WorkspaceStore, runId: string): Promise<ActiveRun | null> {
  const raw = await ws.readText(`${ws.home}/.shipwright/instrumentation/active/${runId}.json`);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ActiveRun;
  } catch {
    return null;
  }
}

async function saveActiveRun(ws: WorkspaceStore, run: ActiveRun): Promise<void> {
  const path = `${ws.home}/.shipwright/instrumentation/active/${run.run_id}.json`;
  await ws.writeText(path, `${JSON.stringify(run, null, 2)}\n`);
}

async function handleRunMutation(
  cmd: string,
  args: readonly string[],
  ws: WorkspaceStore,
  io: InstrumentIO,
): Promise<number> {
  const runId = flagVal(args, "--run-id");
  if (!runId) {
    io.err(`Usage: shipwright instrument ${cmd} --run-id <id> ...`);
    return 1;
  }
  if (cmd === "start") {
    const run: ActiveRun = {
      run_id: runId,
      issue: flagVal(args, "--issue") ?? "0",
      started_at: new Date().toISOString(),
      stages: {},
      metrics: [],
    };
    await saveActiveRun(ws, run);
    await emitEvent(ws, { type: "instrument.started", run_id: runId, issue: run.issue });
    io.out(`Instrumentation started: ${runId}`);
    return 0;
  }
  const run = await loadActiveRun(ws, runId);
  if (!run) {
    io.err(`Run not found: ${runId}`);
    return 1;
  }
  return applyRunUpdate(cmd, args, run, ws, io);
}

async function recordMetric(
  args: readonly string[],
  run: ActiveRun,
  ws: WorkspaceStore,
  io: InstrumentIO,
): Promise<number> {
  const stage = flagVal(args, "--stage");
  const metric = flagVal(args, "--metric");
  const rawVal = flagVal(args, "--value");
  if (!stage || !metric || rawVal === undefined) {
    io.err(
      "Usage: shipwright instrument record --run-id <id> --stage <s> --metric <m> --value <v>",
    );
    return 1;
  }
  const num = Number(rawVal);
  run.metrics.push({
    stage,
    metric,
    value: Number.isFinite(num) ? num : rawVal,
    ts: new Date().toISOString(),
  });
  await saveActiveRun(ws, run);
  await emitEvent(ws, {
    type: "instrument.metric",
    run_id: run.run_id,
    stage,
    metric,
    value: rawVal,
  });
  io.out(`Recorded metric ${metric}=${rawVal} for ${run.run_id}/${stage}`);
  return 0;
}

async function applyRunUpdate(
  cmd: string,
  args: readonly string[],
  run: ActiveRun,
  ws: WorkspaceStore,
  io: InstrumentIO,
): Promise<number> {
  if (cmd === "record") return recordMetric(args, run, ws, io);
  const stage = flagVal(args, "--stage");
  if (cmd === "stage-start" || cmd === "stage-end") {
    if (!stage) {
      io.err(`Usage: shipwright instrument ${cmd} --run-id <id> --stage <s>`);
      return 1;
    }
    const slot = run.stages[stage] ?? {};
    run.stages[stage] = slot;
    if (cmd === "stage-start") slot.started_at = new Date().toISOString();
    else {
      slot.ended_at = new Date().toISOString();
      slot.result = flagVal(args, "--result") ?? "success";
    }
    await saveActiveRun(ws, run);
    io.out(`${cmd}: ${run.run_id}/${stage}`);
    return 0;
  }
  const result = flagVal(args, "--result") ?? "success";
  const completed = { ...run, result, finished_at: new Date().toISOString() };
  await appendLine(ws, `${ws.home}/.shipwright/instrumentation.jsonl`, JSON.stringify(completed));
  await ws.remove(`${ws.home}/.shipwright/instrumentation/active/${run.run_id}.json`);
  await emitEvent(ws, { type: "instrument.finished", run_id: run.run_id, result });
  io.out(`Instrumentation finished: ${run.run_id} (${result})`);
  return 0;
}

export async function runInstrument(
  args: readonly string[],
  ws: WorkspaceStore,
  io: InstrumentIO,
): Promise<number> {
  const cmd = args[0] ?? "help";
  if (cmd === "help" || cmd === "--help" || cmd === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (
    cmd === "start" ||
    cmd === "record" ||
    cmd === "stage-start" ||
    cmd === "stage-end" ||
    cmd === "finish"
  ) {
    return handleRunMutation(cmd, args, ws, io);
  }
  if (cmd === "trends" || cmd === "export") {
    const raw = await ws.readText(`${ws.home}/.shipwright/instrumentation.jsonl`);
    if (!raw?.trim()) {
      io.out("No completed runs found.");
      return 0;
    }
    io.out(cmd === "export" ? raw.trim() : `Completed runs: ${raw.trim().split("\n").length}`);
    return 0;
  }
  io.err(`Unknown command: ${cmd}`);
  return 1;
}
