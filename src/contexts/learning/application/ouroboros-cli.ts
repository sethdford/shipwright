/**
 * Pillar 4c (v12.0, ADR-0037): F2 CLI handler for `shipwright evolve-harness ouroboros`.
 *
 * Delegates ledger/CVDP/ratchet/kernel-lock loading to `ouroboros-cli-gates.ts`, runs
 * `evaluateOuroborosCycle`, emits optional upgrade plan JSON, and updates canonical
 * `~/.shipwright/v12-telemetry.json` counters (`ouroborosKernelBlocks`).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { evaluateOuroborosCycle, type OuroborosReport } from "../domain/ouroboros-evolver";
import {
  evaluateKernelLock,
  evaluateRatchetGate,
  evaluateVerifierGate,
  flagVal,
  loadLedgerClusters,
  type OuroborosCliDeps,
  type OuroborosCliIO,
  resolveOuroborosPath,
} from "./ouroboros-cli-gates";

export type {
  OuroborosCliDeps,
  OuroborosCliIO,
  VerifierAuditSummary,
  VerifierFileInput,
} from "./ouroboros-cli-gates";

async function bumpV12Telemetry(
  ws: WorkspaceStore | undefined,
  report: OuroborosReport,
): Promise<void> {
  if (!ws?.home) return;
  const path = `${ws.home}/.shipwright/v12-telemetry.json`;
  const existing = await ws.readText(path).catch(() => null);
  let data: Record<string, unknown> = {};
  if (existing) {
    try {
      const parsed = JSON.parse(existing) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      }
    } catch {
      data = {};
    }
  }
  const num = (k: string) =>
    typeof data[k] === "number" && Number.isFinite(data[k]) ? (data[k] as number) : 0;
  data.ouroborosCycles = num("ouroborosCycles") + 1;
  data.ouroborosPromoted = num("ouroborosPromoted") + report.promotedCount;
  data.ouroborosKernelBlocks = num("ouroborosKernelBlocks") + report.kernelBlockedCount;
  data.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(data, null, 2)}\n`).catch(() => {});
}

function renderOuroborosHuman(report: OuroborosReport): string {
  const lines = [
    `Ouroboros Bounded Self-Evolution: kernelIntact=${report.kernelIntact}, promoted=${report.promotedCount}, rejected=${report.rejectedCount}, kernelBlocked=${report.kernelBlockedCount}`,
    ...report.proposals.map(
      (p) => `  [${p.status}] ${p.proposalId} (${p.targetPath}): ${p.reason}`,
    ),
  ];
  return lines.join("\n");
}

function parseMinOccurrences(args: readonly string[], io: OuroborosCliIO): number | null {
  const raw = flagVal(args, "--min-occurrences");
  if (!raw) return 3;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    io.err(`Invalid --min-occurrences '${raw}': must be an integer >= 1`);
    return null;
  }
  return n;
}

export async function runOuroborosCli(
  args: readonly string[],
  io: OuroborosCliIO,
  deps: OuroborosCliDeps = {},
): Promise<number> {
  const minOcc = parseMinOccurrences(args, io);
  if (minOcc === null) return 2;
  const clusters = await loadLedgerClusters(flagVal(args, "--ledger"), deps.ws, io);
  if (!clusters) return 2;
  const verifier = await evaluateVerifierGate(args, deps, io);
  if (!verifier) return 2;
  const ratchet = await evaluateRatchetGate(args, deps.ws, io);
  if (!ratchet) return 2;
  const lock = await evaluateKernelLock(args, deps, io);
  if (!lock) return 2;
  const gate = {
    cvdpAuditPassed: verifier.passed,
    ratchetAccepted: ratchet.accepted,
    passRateDelta: ratchet.delta,
    kernelIntegrity: lock.integrity,
  };
  const report = evaluateOuroborosCycle(clusters, gate, minOcc);
  await bumpV12Telemetry(deps.ws, report);
  const payload = {
    ...report,
    ...(verifier.audit ? { cvdpAudit: verifier.audit } : {}),
    kernelSnapshot: { ...lock.snapshot },
  };
  const outPath = flagVal(args, "--out");
  if (outPath && deps.ws) {
    await deps.ws.writeText(
      resolveOuroborosPath(deps.ws, outPath),
      `${JSON.stringify(payload, null, 2)}\n`,
    );
  }
  io.out(args.includes("--json") ? JSON.stringify(payload, null, 2) : renderOuroborosHuman(report));
  return report.kernelIntact ? 0 : 2;
}
