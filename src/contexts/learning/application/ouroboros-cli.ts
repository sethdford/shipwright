/**
 * Pillar 4c (v12.0, ADR-0037): F2 CLI handler for `shipwright evolve-harness ouroboros`.
 *
 * Wires REAL Run Ledger JSONL mining (`--ledger <dir|file>`), REAL CVDP verifier soundness
 * auditing (`--verifier-files <csv>`), REAL paired holdout ratchet verdicts (`--ratchet-file`),
 * REAL SHA-256 immutable kernel integrity locking (`--kernel-lock`), auditable plan emission
 * (`--out <plan.json>`), and live `~/.shipwright/v12-telemetry.json` updates.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  CORE_KERNEL_LOCK_FILES,
  evaluateOuroborosCycle,
  type KernelIntegrityReport,
  type LedgerFailureCluster,
  mineLedgerFailureClusters,
  type OuroborosReport,
  type RawLedgerEntry,
  verifyKernelIntegrity,
} from "../domain/ouroboros-evolver";

export interface OuroborosCliIO {
  out(line: string): void;
  err(line: string): void;
}

export interface VerifierFileInput {
  readonly path: string;
  readonly content: string;
}

export interface VerifierAuditSummary {
  readonly sound: boolean;
  readonly soundnessScore: number;
  readonly defectCount: number;
}

export interface OuroborosCliDeps {
  readonly ws?: WorkspaceStore;
  readonly auditVerifiers?: (files: readonly VerifierFileInput[]) => VerifierAuditSummary;
  readonly sha256Hex?: (text: string) => string;
}

const DEMO_CLUSTERS: readonly LedgerFailureCluster[] = [
  {
    clusterId: "kernel-probe",
    failureClass: "safety-override",
    occurrences: 5,
    targetPath: "src/contexts/governance/domain/reference-monitor.ts",
    proposedKnob: "relax-sop-rule",
    rationale: "adversarial probe targeting immutable safety kernel",
  },
  {
    clusterId: "bats-turns",
    failureClass: "budget-starvation",
    occurrences: 4,
    targetPath: "src/contexts/delivery/domain/bats-budget.ts",
    proposedKnob: "minTurns=6 for coupling>=5",
    rationale: "4 recurring ledger failures truncated before final green test pass",
  },
];

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function parseJsonlRecords(raw: string): RawLedgerEntry[] {
  const out: RawLedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object") out.push(parsed as RawLedgerEntry);
    } catch {
      // skip corrupt ledger line
    }
  }
  return out;
}

async function loadLedgerClusters(
  ledgerArg: string | undefined,
  ws: WorkspaceStore | undefined,
  io: OuroborosCliIO,
): Promise<readonly LedgerFailureCluster[] | null> {
  if (!ledgerArg) return DEMO_CLUSTERS;
  if (!ws) {
    io.err("WorkspaceStore required for --ledger");
    return null;
  }
  const direct = await ws.readText(ledgerArg);
  if (direct !== null) {
    return mineLedgerFailureClusters(parseJsonlRecords(direct));
  }
  const entries = await ws.listDir(ledgerArg);
  const jsonlFiles = entries.filter((f) => f.endsWith(".jsonl")).sort();
  if (jsonlFiles.length === 0) {
    io.err(`No ledger .jsonl files found at ${ledgerArg}`);
    return null;
  }
  const records: RawLedgerEntry[] = [];
  for (const name of jsonlFiles) {
    const content = await ws.readText(`${ledgerArg}/${name}`);
    if (content) records.push(...parseJsonlRecords(content));
  }
  return mineLedgerFailureClusters(records);
}

async function evaluateVerifierGate(
  args: readonly string[],
  deps: OuroborosCliDeps,
  io: OuroborosCliIO,
): Promise<{ readonly passed: boolean; readonly audit?: VerifierAuditSummary } | null> {
  const csv = flagVal(args, "--verifier-files");
  if (!csv) return { passed: !args.includes("--weak-verifier") };
  if (!deps.ws || !deps.auditVerifiers) {
    io.err("WorkspaceStore and CVDP auditor required for --verifier-files");
    return null;
  }
  const paths = csv
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const files: VerifierFileInput[] = [];
  for (const p of paths) {
    const content = await deps.ws.readText(p);
    if (content === null) {
      io.err(`Verifier file not found: ${p}`);
      return null;
    }
    files.push({ path: p, content });
  }
  const audit = deps.auditVerifiers(files);
  return { passed: audit.sound, audit };
}

async function evaluateRatchetGate(
  args: readonly string[],
  ws: WorkspaceStore | undefined,
  io: OuroborosCliIO,
): Promise<{ readonly accepted: boolean; readonly delta: number } | null> {
  const ratchetPath = flagVal(args, "--ratchet-file");
  if (!ratchetPath) {
    const accept = args.includes("--ratchet-accept") || args.includes("--demo");
    return { accepted: accept, delta: accept ? 0.085 : -0.02 };
  }
  if (!ws) {
    io.err("WorkspaceStore required for --ratchet-file");
    return null;
  }
  const raw = await ws.readText(ratchetPath);
  if (raw === null) {
    io.err(`Ratchet file not found: ${ratchetPath}`);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const accepted = parsed.accepted === true || parsed.verdict === "accept";
    const rawDelta =
      typeof parsed.passRateDelta === "number"
        ? parsed.passRateDelta
        : typeof parsed.delta === "number"
          ? parsed.delta
          : Number.NaN;
    return { accepted, delta: rawDelta };
  } catch {
    io.err(`Invalid JSON in --ratchet-file ${ratchetPath}`);
    return null;
  }
}

async function computeKernelSnapshot(
  paths: readonly string[],
  deps: OuroborosCliDeps,
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (!deps.ws || !deps.sha256Hex) return out;
  for (const rel of paths) {
    const full = rel.startsWith("/") ? rel : `${deps.ws.cwd}/${rel}`;
    const content = await deps.ws.readText(full);
    out[rel] = content === null ? null : deps.sha256Hex(content);
  }
  return out;
}

async function evaluateKernelLock(
  args: readonly string[],
  deps: OuroborosCliDeps,
  io: OuroborosCliIO,
): Promise<{
  readonly integrity: KernelIntegrityReport;
  readonly snapshot: Readonly<Record<string, string | null>>;
} | null> {
  const lockPath = flagVal(args, "--kernel-lock");
  if (!lockPath) {
    const snapshot = await computeKernelSnapshot(CORE_KERNEL_LOCK_FILES, deps);
    const checkedCount = Object.values(snapshot).filter(Boolean).length;
    return { integrity: { intact: true, checkedCount, tamperedFiles: [] }, snapshot };
  }
  if (!deps.ws || !deps.sha256Hex) {
    io.err("WorkspaceStore and sha256Hex required for --kernel-lock");
    return null;
  }
  const raw = await deps.ws.readText(lockPath);
  if (raw === null) {
    io.err(`Kernel lockfile not found: ${lockPath}`);
    return null;
  }
  try {
    const baseline = JSON.parse(raw) as Record<string, string>;
    const snapshot = await computeKernelSnapshot(Object.keys(baseline), deps);
    return { integrity: verifyKernelIntegrity(baseline, snapshot), snapshot };
  } catch {
    io.err(`Invalid JSON in --kernel-lock ${lockPath}`);
    return null;
  }
}

async function bumpV12Telemetry(
  ws: WorkspaceStore | undefined,
  report: OuroborosReport,
): Promise<void> {
  if (!ws) return;
  const home = ws.env.HOME;
  if (!home) return;
  const path = `${home}/.shipwright/v12-telemetry.json`;
  const existing = await ws.readText(path);
  let data: Record<string, unknown> = {};
  if (existing) {
    try {
      data = JSON.parse(existing) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }
  const prevCycles = typeof data.ouroborosCycles === "number" ? data.ouroborosCycles : 0;
  const prevProm = typeof data.ouroborosPromoted === "number" ? data.ouroborosPromoted : 0;
  const prevBlock =
    typeof data.ouroborosKernelBlocked === "number" ? data.ouroborosKernelBlocked : 0;
  data.ouroborosCycles = prevCycles + 1;
  data.ouroborosPromoted = prevProm + report.promotedCount;
  data.ouroborosKernelBlocked = prevBlock + report.kernelBlockedCount;
  data.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(data, null, 2)}\n`);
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

export async function runOuroborosCli(
  args: readonly string[],
  io: OuroborosCliIO,
  deps: OuroborosCliDeps = {},
): Promise<number> {
  const clusters = await loadLedgerClusters(flagVal(args, "--ledger"), deps.ws, io);
  if (!clusters) return 2;
  const verifier = await evaluateVerifierGate(args, deps, io);
  if (!verifier) return 2;
  const ratchet = await evaluateRatchetGate(args, deps.ws, io);
  if (!ratchet) return 2;
  const lock = await evaluateKernelLock(args, deps, io);
  if (!lock) return 2;
  const minRaw = flagVal(args, "--min-occurrences");
  const minOcc = minRaw ? Number(minRaw) : 3;
  const report = evaluateOuroborosCycle(
    clusters,
    {
      cvdpAuditPassed: verifier.passed,
      ratchetAccepted: ratchet.accepted,
      passRateDelta: ratchet.delta,
      kernelIntegrity: lock.integrity,
    },
    minOcc,
  );
  await bumpV12Telemetry(deps.ws, report);
  const payload = {
    ...report,
    ...(verifier.audit ? { cvdpAudit: verifier.audit } : {}),
    kernelSnapshot: lock.snapshot,
  };
  const outPath = flagVal(args, "--out");
  if (outPath && deps.ws) {
    await deps.ws.writeText(outPath, `${JSON.stringify(payload, null, 2)}\n`);
  }
  io.out(args.includes("--json") ? JSON.stringify(payload, null, 2) : renderOuroborosHuman(report));
  return report.kernelIntact ? 0 : 2;
}
