/**
 * Shipwright v7.0 Pillar 5 — Proof-Carrying Change (PCC) Verification Use Case (F2).
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { createBlankPccBundle } from "../domain/pcc-blank";
import {
  createReferencePccBundle,
  type PccBundle,
  type PccReport,
  verifyProofCarryingChange,
} from "../domain/pcc-kernel";
import { buildSarifLog } from "../domain/sarif";

import { runProveTcb } from "./tcb-kernel-cli";

export interface PccIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const HELP_TEXT = [
  "Usage:",
  "  shipwright pcc verify --bundle <bundle.json> [--min-mutation 80] [--min-eq 100] [--machine-tcb] [--sarif <out.sarif>] [--json]",
  "  shipwright pcc init [--out <bundle.json>] [--commit <sha>] [--demo] [--json]",
].join("\n");

interface PccArgs {
  readonly sub: string;
  readonly bundlePath: string;
  readonly outPath: string;
  readonly sarifPath: string;
  readonly commitSha: string;
  readonly minMutation: number;
  readonly minEq: number;
  readonly machineTcb: boolean;
  readonly json: boolean;
}

function parsePccArgs(args: readonly string[]): PccArgs {
  const values = new Map<string, string>();
  const [sub = "help", ...rest] = args;
  rest.forEach((word, i) => {
    const next = rest[i + 1];
    if (word.startsWith("--") && next) values.set(word, next);
  });
  return {
    sub,
    bundlePath: values.get("--bundle") ?? "",
    outPath: values.get("--out") ?? "",
    sarifPath: values.get("--sarif") ?? "",
    commitSha: values.get("--commit") ?? "0".repeat(40),
    minMutation: Number(values.get("--min-mutation") ?? "80"),
    minEq: Number(values.get("--min-eq") ?? "100"),
    machineTcb: rest.includes("--machine-tcb"),
    json: rest.includes("--json"),
  };
}

function renderPccReport(r: PccReport): string {
  const lines = [
    `pcc: ${r.verdict} (${r.passedCount}/${r.totalGates} gates passed, digest=${r.bundleDigest})`,
  ];
  for (const g of r.gates) {
    lines.push(`  ${g.passed ? "✓" : "✗"} ${g.id}: ${g.detail}`);
  }
  return `${lines.join("\n")}\n`;
}

async function persistPccTelemetry(
  ws: WorkspaceStore,
  bundle: PccBundle,
  report: PccReport,
): Promise<void> {
  const path = `${ws.home}/.shipwright/pcc-latest.json`;
  try {
    const prevRaw = await ws.readText(path);
    const prev = prevRaw
      ? (JSON.parse(prevRaw) as { recordedVerdicts?: number; allowedVerdicts?: number })
      : {};
    const recordedVerdicts = Number(prev.recordedVerdicts ?? 0) + 1;
    const allowedVerdicts =
      Number(prev.allowedVerdicts ?? 0) + (report.allowZeroHumanMerge ? 1 : 0);
    const autoMergeRatePct = Math.round((allowedVerdicts / recordedVerdicts) * 10000) / 100;
    await ws.writeText(
      path,
      `${JSON.stringify(
        {
          recordedVerdicts,
          allowedVerdicts,
          autoMergeRatePct,
          satisfixCoveragePct: bundle.satisfix.coveragePct,
          lastVerdict: report.verdict,
          passedCount: report.passedCount,
          totalGates: report.totalGates,
          bundleDigest: report.bundleDigest,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
    );
  } catch {
    // Telemetry persistence is best-effort
  }
}

async function writePccSarif(
  ws: WorkspaceStore,
  sarifPath: string,
  bundlePath: string,
  report: PccReport,
): Promise<void> {
  const findings = report.gates
    .filter((g) => !g.passed)
    .map((g) => ({
      ruleId: g.id,
      level: "error" as const,
      message: g.detail,
      uri: bundlePath,
      line: 1,
    }));
  await ws.writeText(
    sarifPath,
    `${JSON.stringify(buildSarifLog("Shipwright PCC Kernel", findings), null, 2)}\n`,
  );
}

/** Null when the text is not a bundle: not JSON, or without the parts that the gates read. */
function checkBundle(raw: string, opts: PccArgs): { bundle: PccBundle; report: PccReport } | null {
  try {
    const bundle = JSON.parse(raw) as PccBundle;
    const report = verifyProofCarryingChange(bundle, {
      minMutationKillPct: opts.minMutation,
      minEquivalencePct: opts.minEq,
    });
    return { bundle, report };
  } catch {
    return null;
  }
}

async function attachMachineTcbGate(report: PccReport, ws: WorkspaceStore): Promise<PccReport> {
  const lines: string[] = [];
  const code = await runProveTcb(["--json"], ws, { out: (l) => lines.push(l), err: () => {} });
  let detail = "Native Rust TCB kernel + pre-exec ELF64 + seccomp-bpf failed (fail-closed).";
  if (code === 0) {
    try {
      const parsed = JSON.parse(lines.join("\n")) as { attestation?: { reason?: string } };
      detail = parsed.attestation?.reason ?? "Native Rust TCB cross-attested under seccomp-bpf.";
    } catch {
      detail = "Native Rust TCB passed under seccomp-bpf.";
    }
  }
  const gate = { id: "G9_MACHINE_TCB" as const, passed: code === 0, detail };
  const gates = [...report.gates, gate];
  const passedCount = gates.filter((g) => g.passed).length;
  const allOk = passedCount === gates.length;
  return {
    ...report,
    gates,
    passedCount,
    totalGates: gates.length,
    allowZeroHumanMerge: allOk,
    verdict: allOk ? "ALLOW_ZERO_HUMAN_MERGE" : "REJECT_PROOF_FAILED",
  };
}

export async function runPcc(
  args: readonly string[],
  ws: WorkspaceStore,
  io: PccIO,
): Promise<number> {
  const opts = parsePccArgs(args);
  if (opts.sub === "help" || opts.sub === "--help" || opts.sub === "-h") {
    io.out(`${HELP_TEXT}\n`);
    return 0;
  }
  if (opts.sub === "init") {
    const bundle = args.includes("--demo")
      ? createReferencePccBundle(opts.commitSha)
      : createBlankPccBundle(opts.commitSha);
    const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
    if (opts.outPath) await ws.writeText(opts.outPath, serialized);
    io.out(opts.json || !opts.outPath ? serialized : `Wrote PCC bundle to ${opts.outPath}\n`);
    return 0;
  }
  if (opts.sub !== "verify" || !opts.bundlePath) {
    io.err(`${HELP_TEXT}\n`);
    return 1;
  }
  const raw = await ws.readText(opts.bundlePath);
  if (raw === null) {
    io.err(`Failed to read PCC bundle: ${opts.bundlePath}\n`);
    return 1;
  }
  const checked = checkBundle(raw, opts);
  if (!checked) {
    io.err(`Not a PCC bundle, so nothing was verified: ${opts.bundlePath}\n`);
    return 1;
  }
  const { bundle, report: baseReport } = checked;
  const report = opts.machineTcb ? await attachMachineTcbGate(baseReport, ws) : baseReport;
  await persistPccTelemetry(ws, bundle, report);
  if (opts.sarifPath) await writePccSarif(ws, opts.sarifPath, opts.bundlePath, report);
  io.out(opts.json ? `${JSON.stringify(report, null, 2)}\n` : renderPccReport(report));
  return report.allowZeroHumanMerge ? 0 : 2;
}
