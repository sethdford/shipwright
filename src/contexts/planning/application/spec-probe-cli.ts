/**
 * Shipwright v13.0 Pillar 2 (ADR-0038): F2 CLI handler for `shipwright spec probe`.
 *
 * Runs live Z3 QF_LIA `#probe` non-triviality checks (VACUOUS / TRIVIAL / REFUTED / NON_TRIVIAL)
 * on a frozen specification, failing closed (exit 2, `NOT_RUN`) if `z3` is missing (B6).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  classifyStatementProbe,
  compileStatementProbeSmt2,
  parseSmtOutcome,
  type SmtSatOutcome,
  type StatementProbeReport,
} from "../domain/statement-probe";

export interface SpecProbeIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_PROBE_SPECS = {
  nontrivial: [
    "# Lease Budget Contract",
    "Precondition: retries >= 0",
    "Precondition: retries <= 5",
    "Postcondition: retries <= 3",
  ].join("\n"),
  vacuous: [
    "# Vacuous Contract (impossible preconditions)",
    "Precondition: retries >= 10",
    "Precondition: retries <= 2",
    "Postcondition: budgetRemaining >= 0",
  ].join("\n"),
  trivial: [
    "# Trivial Contract (postcondition already entailed by preconditions)",
    "Precondition: retries >= 5",
    "Postcondition: retries >= 0",
  ].join("\n"),
} as const;

function flagVal(args: readonly string[], flag: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? (args[idx + 1] ?? "") : "";
}

async function runZ3Query(ws: WorkspaceStore, smt2: string): Promise<SmtSatOutcome> {
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  return parseSmtOutcome(res.stdout, res.exitCode, res.timedOut);
}

async function bumpV13ProbeTelemetry(
  ws: WorkspaceStore,
  report: StatementProbeReport,
): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v13-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        cur = parsed as Record<string, unknown>;
      }
    } catch {
      cur = {};
    }
  }
  const prevRuns = typeof cur.statementProbesRun === "number" ? cur.statementProbesRun : 0;
  const prevBlocked = typeof cur.vacuousSpecsBlocked === "number" ? cur.vacuousSpecsBlocked : 0;
  cur.statementProbesRun = prevRuns + 1;
  if (!report.sound) cur.vacuousSpecsBlocked = prevBlocked + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function loadProbeText(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ readonly name: string; readonly text: string } | null> {
  const demoMode = flagVal(args, "--demo-kind") || "nontrivial";
  if (args.includes("--demo")) {
    const text =
      demoMode === "vacuous"
        ? DEMO_PROBE_SPECS.vacuous
        : demoMode === "trivial"
          ? DEMO_PROBE_SPECS.trivial
          : DEMO_PROBE_SPECS.nontrivial;
    return { name: `Demo_${demoMode}`, text };
  }
  const file = flagVal(args, "--file") || flagVal(args, "-f");
  const text = file ? await ws.readText(file) : null;
  return text === null ? null : { name: "SpecContract", text };
}

export async function runSpecProbe(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecProbeIO,
): Promise<number> {
  const loaded = await loadProbeText(args, ws);
  if (!loaded) {
    io.err(
      "Usage: shipwright spec probe (--file <spec.md> | --demo [--demo-kind nontrivial|vacuous|trivial]) [--json]\n",
    );
    return 1;
  }
  const q = compileStatementProbeSmt2(loaded.text, loaded.name);
  const [antecedent, goalWithAntecedent, negatedGoalWithAntecedent] = await Promise.all([
    runZ3Query(ws, q.antecedentSatSmt2),
    runZ3Query(ws, q.goalSatSmt2),
    runZ3Query(ws, q.negationSatSmt2),
  ]);
  const report = classifyStatementProbe({
    preconditionCount: q.preconditionCount,
    goalCount: q.goalCount,
    antecedent,
    goalWithAntecedent,
    negatedGoalWithAntecedent,
  });
  await bumpV13ProbeTelemetry(ws, report);
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : `spec probe [${report.verdict}] (sound=${report.sound}): ${report.reason}\n`,
  );
  return report.sound ? 0 : 2;
}
