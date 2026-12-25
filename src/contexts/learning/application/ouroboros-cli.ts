/**
 * Pillar 4c (v12.0, ADR-0037): F2 CLI handler for `shipwright evolve-harness ouroboros`.
 *
 * Delegates ledger/CVDP/ratchet/kernel-lock loading to `ouroboros-cli-gates.ts`, runs
 * `evaluateOuroborosCycle`, emits optional upgrade plan JSON, and updates canonical
 * `~/.shipwright/v12-telemetry.json` counters (`ouroborosKernelBlocks`).
 */

import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import { evaluateOuroborosCycle, type OuroborosReport } from "../domain/ouroboros-evolver";
import {
  evaluateKernelLock,
  evaluateRatchetGate,
  evaluateVerifierGate,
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
  const raw = optionValue(args, "--min-occurrences");
  if (!raw) return 3;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    io.err(`Invalid --min-occurrences '${raw}': must be an integer >= 1`);
    return null;
  }
  return n;
}

async function savePayload(args: readonly string[], { ws }: OuroborosCliDeps, payload: unknown) {
  const outPath = optionValue(args, "--out");
  if (!outPath || !ws) return;
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  await ws.writeText(resolveOuroborosPath(ws, outPath), text);
}

export async function runOuroborosCli(
  args: readonly string[],
  io: OuroborosCliIO,
  deps: OuroborosCliDeps = {},
): Promise<number> {
  const minOcc = parseMinOccurrences(args, io);
  if (minOcc === null) return 2;
  const clusters = await loadLedgerClusters(optionValue(args, "--ledger"), deps.ws, io);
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
  await addCounts(deps.ws, "v12", {
    ouroborosCycles: 1,
    ouroborosPromoted: report.promotedCount,
    ouroborosKernelBlocks: report.kernelBlockedCount,
  });
  const payload = {
    ...report,
    ...(verifier.audit ? { cvdpAudit: verifier.audit } : {}),
    kernelSnapshot: { ...lock.snapshot },
  };
  await savePayload(args, deps, payload);
  io.out(args.includes("--json") ? JSON.stringify(payload, null, 2) : renderOuroborosHuman(report));
  return report.kernelIntact ? 0 : 2;
}
