/**
 * Port of `scripts/sw-predictive.sh` (F2 — uses WorkspaceStore port only).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  assessPredictiveRisk,
  detectDurationAnomaly,
  updateEmaBaseline,
} from "../domain/decision-engine";

export interface PredictIO {
  out(line: string): void;
  err(line: string): void;
}

const HELP_TEXT = [
  "shipwright predict — Predictive risk scoring, anomaly detection & EMA baselines",
  "",
  "USAGE",
  "  shipwright predict <risk|anomaly|baseline|prevent|help> [args]",
  "  shipwright predict risk <text | --issue N> [--json]   Score a change (always prints JSON)",
].join("\n");

function baselinePath(ws: WorkspaceStore): string {
  return `${ws.home}/.shipwright/predictive-baselines.json`;
}

async function emitEvent(
  ws: WorkspaceStore,
  type: string,
  data: Record<string, unknown>,
): Promise<void> {
  const file = ws.env.EVENTS_FILE ?? `${ws.home}/.shipwright/events.jsonl`;
  const prev = (await ws.readText(file)) ?? "";
  await ws.writeText(
    file,
    `${prev}${JSON.stringify({ type, ...data, ts: new Date().toISOString() })}\n`,
  );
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
  const baselines = await loadBaselines(ws);
  const base = args[3] ? Number(args[3]) : (baselines[metric] ?? null);
  const res = detectDurationAnomaly(value, base);
  if (res.status === "critical") {
    await emitEvent(ws, "predictive.anomaly_critical", { metric, ...res });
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
  const baselines = await loadBaselines(ws);
  const next = updateEmaBaseline(baselines[metric] ?? null, value);
  baselines[metric] = next;
  await ws.writeText(baselinePath(ws), `${JSON.stringify(baselines, null, 2)}\n`);
  io.out(JSON.stringify({ metric, baseline: next }));
  return 0;
}

/** The issue's title and body from GitHub, or null when they can't be read. */
async function issueText(ws: WorkspaceStore, issue: string): Promise<string | null> {
  const res = await ws.run(["gh", "issue", "view", issue, "--json", "title,body"]);
  if (res.exitCode !== 0) return null;
  const { title = "", body = "" } = JSON.parse(res.stdout) as { title?: string; body?: string };
  return `${title}\n${body}`.trim();
}

async function handleRisk(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PredictIO,
): Promise<number> {
  const at = args.indexOf("--issue");
  const issue = at < 0 ? null : (args[at + 1] ?? "");
  if (issue !== null && !/^\d+$/.test(issue)) {
    io.err(`--issue needs an issue number, not "${issue}"`);
    return 2;
  }
  const text = issue
    ? await issueText(ws, issue)
    : args.filter((arg) => arg !== "--json").join(" ");
  if (!text?.trim()) {
    io.err(
      issue
        ? `Cannot read issue ${issue} from GitHub, so no risk was scored.`
        : "Nothing to score.",
    );
    return 1;
  }
  const res = assessPredictiveRisk(text);
  await emitEvent(ws, "predictive.risk_assessed", {
    risk_score: res.risk_score,
    level: res.level,
  });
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
  if (sub === "prevent") {
    const stage = args[1] ?? "";
    const patterns = (await ws.readText(`${ws.home}/.shipwright/memory/failures.json`)) ?? "";
    io.out(
      stage && patterns.includes(stage)
        ? `Failures are recorded for ${stage}: see \`shipwright memory show\`.`
        : `No failures are recorded for ${stage}.`,
    );
    return 0;
  }
  io.err(`Unknown command: ${sub}`);
  return 1;
}
