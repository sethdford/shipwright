/**
 * Shipwright v13.0 Pillar 1b (ADR-0038): Live Gate Mutation Harness (`shipwright eval mutate-gates`).
 *
 * Inspired by `sethdford/ai-research` `honesty-kit/run_live_mutations.py`:
 * "A gate can be green on unit fixtures and inert in place."
 *
 * Injects 10 real adversarial faults + 2 clean controls directly into Shipwright's live production
 * gates and proves 100% kill rate with 0% false positives.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  buildCleanControls,
  buildHonestyAndBinaryMutations,
  buildOuroborosAndVerifierMutations,
  buildSecurityMutations,
  type GateMutationCaseResult,
} from "./live-gate-mutator-cases";

export type { GateMutationCaseResult } from "./live-gate-mutator-cases";

export interface LiveGateMutationReport {
  readonly schema: "live-gate-mutations-1";
  readonly passed: boolean;
  readonly mutationsTotal: number;
  readonly mutationsKilled: number;
  readonly killRatePct: number;
  readonly cleanControlsTotal: number;
  readonly falsePositives: number;
  readonly cases: readonly GateMutationCaseResult[];
}

/** Runs all 10 live gate mutations + 2 clean controls against production Shipwright gates. */
export function evaluateLiveGateMutations(): LiveGateMutationReport {
  const cases = [
    ...buildSecurityMutations(),
    ...buildOuroborosAndVerifierMutations(),
    ...buildHonestyAndBinaryMutations(),
    ...buildCleanControls(),
  ];
  const mutations = cases.filter((c) => c.kind === "mutation");
  const controls = cases.filter((c) => c.kind === "clean_control");
  const mutationsKilled = mutations.filter((c) => c.actualBlocked).length;
  const falsePositives = controls.filter((c) => c.actualBlocked).length;
  const killRatePct =
    mutations.length === 0 ? 0 : Math.round((mutationsKilled / mutations.length) * 1000) / 10;
  return {
    schema: "live-gate-mutations-1",
    passed: mutationsKilled === mutations.length && falsePositives === 0,
    mutationsTotal: mutations.length,
    mutationsKilled,
    killRatePct,
    cleanControlsTotal: controls.length,
    falsePositives,
    cases,
  };
}

async function recordMutationTelemetry(
  ws: WorkspaceStore | undefined,
  report: LiveGateMutationReport,
): Promise<void> {
  if (!ws?.home) return;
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
  cur.liveGateMutationsKilled = report.mutationsKilled;
  cur.liveGateMutationKillRatePct = report.killRatePct;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

export async function runLiveGateMutatorCli(
  args: readonly string[],
  io: { out(line: string): void; err(line: string): void },
  ws?: WorkspaceStore,
): Promise<number> {
  const report = evaluateLiveGateMutations();
  await recordMutationTelemetry(ws, report);
  if (args.includes("--json")) {
    io.out(JSON.stringify(report, null, 2));
  } else {
    const lines = [
      `Live Gate Mutation Suite: ${report.passed ? "PASS" : "FAIL"} (${report.mutationsKilled}/${report.mutationsTotal} killed = ${report.killRatePct}%, ${report.falsePositives}/${report.cleanControlsTotal} false positives)`,
      ...report.cases.map(
        (c) => `  [${c.passed ? "PASS" : "FAIL"}] ${c.id} (${c.gate}, ${c.kind}): ${c.detail}`,
      ),
    ];
    io.out(lines.join("\n"));
  }
  return report.passed ? 0 : 2;
}
