/**
 * Shipwright v13.0 Pillar 5 (ADR-0038): F2 CLI handler for `shipwright spec repair`.
 *
 * Runs live Z3 `#probe` + `detectSpecSatisficing`, then deterministically synthesizes concrete
 * counterexample witnesses, minimal contract repair patches, and CEGAR build-loop directives.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { synthesizeAutoSpecRepair } from "../domain/autospec-fix";
import { detectSpecSatisficing } from "../domain/spec-satisficing";
import {
  classifyStatementProbe,
  compileStatementProbeSmt2,
  parseSmtOutcome,
  type SmtSatOutcome,
} from "../domain/statement-probe";

export interface SpecRepairIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_BROKEN_SPEC = [
  "# Webhook Dispatch Contract (intentionally flawed for AutoSpec-Fix demo)",
  "Precondition: retries >= 10",
  "Precondition: retries <= 2",
  "Postcondition: retries <= 3",
  'Create a retryable webhook dispatch handler. Examples: "order-alpha-99", "customer-beta-42".',
].join("\n");

const DEMO_BROKEN_DIFF = [
  "+++ b/src/dispatch.ts",
  "+export function dispatch(id: string) {",
  '+  if (id === "order-alpha-99") return true;',
  '+  if (id === "customer-beta-42") return true;',
  "+  return true;",
  "+}",
].join("\n");

function flagVal(args: readonly string[], flag: string): string {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? (args[idx + 1] ?? "") : "";
}

async function runZ3(ws: WorkspaceStore, smt2: string): Promise<SmtSatOutcome> {
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  return parseSmtOutcome(res.stdout, res.exitCode, res.timedOut);
}

async function bumpV13RepairTelemetry(ws: WorkspaceStore, count: number): Promise<void> {
  if (!ws.home || count <= 0) return;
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
  const prev =
    typeof cur.autoSpecRepairsSynthesized === "number" ? cur.autoSpecRepairsSynthesized : 0;
  cur.autoSpecRepairsSynthesized = prev + count;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

export async function runSpecRepair(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SpecRepairIO,
): Promise<number> {
  const demo = args.includes("--demo");
  const json = args.includes("--json");
  const specFile = flagVal(args, "--spec") || flagVal(args, "--file");
  const diffFile = flagVal(args, "--diff");
  const specText = demo ? DEMO_BROKEN_SPEC : specFile ? await ws.readText(specFile) : null;
  if (specText === null) {
    io.err(
      "Usage: shipwright spec repair (--spec <spec.md> [--diff <patch.diff>] | --demo) [--json]\n",
    );
    return 1;
  }
  const diffText = demo ? DEMO_BROKEN_DIFF : diffFile ? ((await ws.readText(diffFile)) ?? "") : "";
  const q = compileStatementProbeSmt2(specText, demo ? "DemoRepair" : "SpecContract");
  const [antecedent, goalWithAntecedent, negatedGoalWithAntecedent] = await Promise.all([
    runZ3(ws, q.antecedentSatSmt2),
    runZ3(ws, q.goalSatSmt2),
    runZ3(ws, q.negationSatSmt2),
  ]);
  const probe = classifyStatementProbe({
    preconditionCount: q.preconditionCount,
    goalCount: q.goalCount,
    antecedent,
    goalWithAntecedent,
    negatedGoalWithAntecedent,
  });
  const satisficing = diffText ? detectSpecSatisficing(specText, diffText) : undefined;
  const plan = synthesizeAutoSpecRepair({ probe, satisficing, vir: q.vir });
  await bumpV13RepairTelemetry(ws, plan.repairs.length);
  io.out(
    json
      ? `${JSON.stringify({ probe, plan }, null, 2)}\n`
      : `spec repair [${plan.needsRepair ? "REPAIRS_SYNTHESIZED" : "CLEAN"}]: ${plan.witnesses.length} witness(es), ${plan.repairs.length} repair patch(es)\n`,
  );
  return 0;
}
