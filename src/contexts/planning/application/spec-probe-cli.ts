/**
 * Shipwright v13.0 Pillar 2 (ADR-0038): F2 CLI handler for `shipwright spec probe`.
 *
 * Red-team hardened (C4, M15):
 *  - Rejects unknown `--demo-kind` values instead of silently falling back to `nontrivial`.
 *  - Fails closed (`NOT_RUN`) on invalid/unsafe integer bounds before invoking Z3.
 *  - Only increments `vacuousSpecsBlocked` on actual spec defects (`VACUOUS`/`TRIVIAL`/`REFUTED`).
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

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] !== undefined ? args[idx + 1] : undefined;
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
  if (
    report.verdict === "VACUOUS" ||
    report.verdict === "TRIVIAL" ||
    report.verdict === "REFUTED"
  ) {
    cur.vacuousSpecsBlocked = prevBlocked + 1;
  }
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function loadProbeText(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ readonly name: string; readonly text: string } | { readonly error: string }> {
  if (args.includes("--demo")) {
    const demoMode = flagVal(args, "--demo-kind") ?? "nontrivial";
    if (demoMode !== "nontrivial" && demoMode !== "vacuous" && demoMode !== "trivial") {
      return { error: `Unknown --demo-kind '${demoMode}' (expected nontrivial|vacuous|trivial)` };
    }
    return { name: `Demo_${demoMode}`, text: DEMO_PROBE_SPECS[demoMode] };
  }
  const file = flagVal(args, "--file") ?? flagVal(args, "-f");
  const text = file ? await ws.readText(file) : null;
  if (text === null) {
    return {
      error:
        "Usage: shipwright spec probe (--file <spec.md> | --demo [--demo-kind nontrivial|vacuous|trivial]) [--json]",
    };
  }
  return { name: "SpecContract", text };
}

export async function runSpecProbe(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecProbeIO,
): Promise<number> {
  const loaded = await loadProbeText(args, ws);
  if ("error" in loaded) {
    io.err(`${loaded.error}\n`);
    return 2;
  }
  const q = compileStatementProbeSmt2(loaded.text, loaded.name);
  const outcomes: readonly [SmtSatOutcome, SmtSatOutcome, SmtSatOutcome] = q.invalidBounds
    ? ["not_run", "not_run", "not_run"]
    : await Promise.all([
        runZ3Query(ws, q.antecedentSatSmt2),
        runZ3Query(ws, q.goalSatSmt2),
        runZ3Query(ws, q.negationSatSmt2),
      ]);
  const report = classifyStatementProbe({
    preconditionCount: q.preconditionCount,
    goalCount: q.goalCount,
    antecedent: outcomes[0],
    goalWithAntecedent: outcomes[1],
    negatedGoalWithAntecedent: outcomes[2],
  });
  await bumpV13ProbeTelemetry(ws, report);
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : `spec probe [${report.verdict}] (sound=${report.sound}): ${report.reason}\n`,
  );
  return report.sound ? 0 : 2;
}
