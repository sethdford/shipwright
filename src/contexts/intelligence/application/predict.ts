/**
 * Port of `scripts/sw-predictive.sh` (F2 — uses WorkspaceStore port only).
 */
import { recordEvent } from "../../../shared/kernel/event-log";
import { pastRunsHere } from "../../../shared/kernel/past-runs";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { recurringSymptoms, usualStageSeconds } from "../../learning";
import { detectDurationAnomaly, updateEmaBaseline } from "../domain/duration-anomaly";
import { type IssueRisk, riskOfIssue } from "../domain/issue-risk";
import { levelOfOdds, MIN_RUNS, oddsOfNextRun, type RunOdds } from "../domain/run-odds";
import { parseIssueText, readIssue } from "./issue-text";

export interface PredictIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright predict — What earlier runs say about the next one",
  "",
  "USAGE",
  "  shipwright predict <risk|anomaly|baseline|prevent|help> [args]",
  "  shipwright predict risk <text | --issue N> [--size fast|standard|full]",
  "                                                        The odds that the next run fails (JSON; --json changes nothing)",
  "  shipwright predict anomaly <stage> <seconds> [usual]   Compare with what the stage usually takes",
  "  shipwright predict baseline <metric> <seconds>        Keep a baseline of your own for a metric",
  "  shipwright predict prevent <stage>                    Failures of a stage that several issues met",
].join("\n");

function baselinePath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/predictive-baselines.json`;
}

async function loadBaselines(ws: WorkspaceStore): Promise<Record<string, number>> {
  const raw = await ws.readText(baselinePath(ws));
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, number>;
  } catch {
    return {};
  }
}

function refuseMetric(sub: string, io: PredictIO): number {
  io.err(`Usage: shipwright predict ${sub} <metric> <seconds>`);
  return 1;
}

async function handleAnomaly(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PredictIO,
): Promise<number> {
  const metric = args[1] ?? "";
  const value = Number(args[2] || Number.NaN);
  if (!metric || !Number.isFinite(value)) return refuseMetric("anomaly", io);
  const usual = args[3] === undefined ? null : Number(args[3]);
  if (usual !== null && !(Number.isFinite(usual) && usual > 0)) {
    io.err(`The usual time must be a number of seconds above 0, not "${args[3]}"`);
    return 1;
  }
  const baselines = await loadBaselines(ws);
  const base = usual ?? baselines[metric] ?? usualStageSeconds(await pastRunsHere(ws), metric);
  const res = detectDurationAnomaly(value, base);
  if (res.status === "critical") {
    await recordEvent(ws, "predictive.anomaly_critical", { metric, ...res });
  }
  io.out(JSON.stringify(res));
  return 0;
}

async function handleBaseline(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PredictIO,
): Promise<number> {
  const metric = args[1] ?? "";
  const value = Number(args[2] || Number.NaN);
  if (!metric || !Number.isFinite(value)) return refuseMetric("baseline", io);
  if (value < 0) {
    io.err(`A baseline must be a number of seconds of 0 or more, not "${args[2]}"`);
    return 1;
  }
  const baselines = await loadBaselines(ws);
  const next = updateEmaBaseline(baselines[metric] ?? null, value);
  baselines[metric] = next;
  await ws.writeText(baselinePath(ws), `${JSON.stringify(baselines, null, 2)}\n`);
  io.out(JSON.stringify({ metric, baseline: next }));
  return 0;
}

/** The failures that more than one issue met in this stage, so that the next run can avoid them. */
async function handlePrevent(stage: string, ws: WorkspaceStore, io: PredictIO): Promise<number> {
  const failures = recurringSymptoms(await ws.runEvents(), Date.now()).filter(
    (failure) => failure.stage === stage,
  );
  if (failures.length === 0) {
    io.out(`No failure of ${stage || "that stage"} came back in the last 30 days.`);
    return 0;
  }
  io.out(`Failures of ${stage} that came back in the last 30 days:`);
  for (const f of failures.slice(0, 5)) io.out(`  ${f.issues} issues: ${f.symptom}`);
  return 0;
}

const percent = (chance: number): number => Math.round(chance * 100);
const optionOf = (args: readonly string[], flag: string): string | null => {
  const at = args.indexOf(flag);
  return at < 0 ? null : (args[at + 1] ?? "");
};
const SIZES = ["fast", "standard", "full"];

function reasonsFor(odds: RunOdds): string[] {
  const { alike, alikeShipped, failedTries, weakStage, runs, shipped } = odds;
  const kind = failedTries > 0 ? "repeated tries like this one" : "first tries like this one";
  return [
    `${shipped} of the last ${runs} runs shipped`,
    ...(alike > 0
      ? [`${alikeShipped} of the ${alike} ${kind} shipped`]
      : [`no ${kind} among them`]),
    ...(failedTries > 0 ? [`this issue failed ${failedTries} time(s) in a row`] : []),
    ...(weakStage
      ? [`${weakStage.failures} of the failed runs stopped at ${weakStage.stage}`]
      : []),
  ];
}

/** The odds from past runs, and beside them what the words of the issue say a mistake could touch. */
function riskReport(odds: RunOdds | null, impact: IssueRisk) {
  const { risk_score: score, level, factors } = impact;
  const touches = { score, level, factors };
  if (!odds) {
    const why = `Fewer than ${MIN_RUNS} runs of this repository have ended, so there are no odds yet.`;
    return { risk_score: null, level: "unknown", reasons: [why], impact: touches };
  }
  return {
    risk_score: percent(1 - odds.chance),
    level: levelOfOdds(odds),
    chance_to_ship: percent(odds.chance),
    interval: [percent(odds.low), percent(odds.high)],
    reasons: reasonsFor(odds),
    usual_seconds: odds.seconds?.usual ?? null,
    slow_seconds: odds.seconds?.slow ?? null,
    usual_cost_usd: odds.costUsd?.usual ?? null,
    high_cost_usd: odds.costUsd?.high ?? null,
    impact: touches,
  };
}

/** The issue text among the arguments: what is left without the flags. */
function typedText(args: readonly string[]): string {
  const size = args.indexOf("--size");
  return args
    .filter((arg, i) => arg !== "--json" && (size < 0 || (i !== size && i !== size + 1)))
    .join(" ");
}

async function handleRisk(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PredictIO,
): Promise<number> {
  const [issue, size] = [optionOf(args, "--issue"), optionOf(args, "--size")];
  if (issue !== null && !/^\d+$/.test(issue)) {
    io.err(`--issue needs an issue number, not "${issue}"`);
    return 2;
  }
  if (size !== null && !SIZES.includes(size)) {
    io.err(`--size takes ${SIZES.join(", ")}, not "${size}"`);
    return 2;
  }
  const read = issue ? await readIssue(ws, issue) : parseIssueText(typedText(args));
  if (!read || !(read.title + read.body).trim()) {
    io.err(
      issue
        ? `Cannot read issue ${issue} from GitHub, so no risk was scored.`
        : "Nothing to score.",
    );
    return 1;
  }
  const odds = oddsOfNextRun(await pastRunsHere(ws), { issue, size });
  const res = riskReport(odds, riskOfIssue(read));
  const { risk_score, level } = res;
  await recordEvent(ws, "predictive.risk_assessed", { risk_score, level, issue });
  io.out(JSON.stringify(res));
  return 0;
}

export async function runPredict(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PredictIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(HELP_TEXT);
    return 0;
  }
  if (sub === "risk") return handleRisk(args.slice(1), ws, io);
  if (sub === "anomaly") return handleAnomaly(args, ws, io);
  if (sub === "baseline") return handleBaseline(args, ws, io);
  if (sub === "prevent") return handlePrevent(args[1] ?? "", ws, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
