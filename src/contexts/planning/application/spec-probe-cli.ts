/**
 * Shipwright v13.0 Pillar 2 (ADR-0038): F2 CLI handler for `shipwright spec probe`.
 *
 * Red-team hardened (C4, M15):
 *  - Rejects unknown `--demo-kind` values instead of silently falling back to `nontrivial`.
 *  - Fails closed (`NOT_RUN`) on invalid/unsafe integer bounds before invoking Z3.
 *  - Only increments `vacuousSpecsBlocked` on actual spec defects (`VACUOUS`/`TRIVIAL`/`REFUTED`).
 */
import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runZ3 } from "../../../shared/kernel/solver";
import {
  classifyStatementProbe,
  compileStatementProbeSmt2,
  parseSmtOutcome,
  type SmtSatOutcome,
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

export async function askStatement(ws: WorkspaceStore, smt2: string): Promise<SmtSatOutcome> {
  const res = await runZ3(ws, smt2);
  return parseSmtOutcome(res.stdout, res.exitCode, res.timedOut);
}

async function loadProbeText(
  args: readonly string[],
  ws: WorkspaceStore,
): Promise<{ readonly name: string; readonly text: string } | { readonly error: string }> {
  if (args.includes("--demo")) {
    const demoMode = optionValue(args, "--demo-kind") ?? "nontrivial";
    if (demoMode !== "nontrivial" && demoMode !== "vacuous" && demoMode !== "trivial") {
      return { error: `Unknown --demo-kind '${demoMode}' (expected nontrivial|vacuous|trivial)` };
    }
    return { name: `Demo_${demoMode}`, text: DEMO_PROBE_SPECS[demoMode] };
  }
  const file = optionValue(args, "--file") ?? optionValue(args, "-f");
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
        askStatement(ws, q.antecedentSatSmt2),
        askStatement(ws, q.goalSatSmt2),
        askStatement(ws, q.negationSatSmt2),
      ]);
  const report = classifyStatementProbe({
    preconditionCount: q.preconditionCount,
    goalCount: q.goalCount,
    antecedent: outcomes[0],
    goalWithAntecedent: outcomes[1],
    negatedGoalWithAntecedent: outcomes[2],
  });
  const blocked = ["VACUOUS", "TRIVIAL", "REFUTED"].includes(report.verdict);
  await addCounts(ws, "v13", { statementProbesRun: 1, vacuousSpecsBlocked: blocked ? 1 : 0 });
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(report, null, 2)}\n`
      : `spec probe [${report.verdict}] (sound=${report.sound}): ${report.reason}\n`,
  );
  return report.sound ? 0 : 2;
}
