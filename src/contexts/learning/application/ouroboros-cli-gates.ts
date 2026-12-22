/**
 * F2 Gate loaders for `shipwright evolve-harness ouroboros` (Ledger, CVDP, Ratchet, Kernel Lock).
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  CORE_KERNEL_LOCK_FILES,
  type KernelIntegrityReport,
  type LedgerFailureCluster,
  mineLedgerFailureClusters,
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

export function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

export function resolveOuroborosPath(ws: WorkspaceStore, p: string): string {
  return p.startsWith("/") ? p : `${ws.cwd}/${p}`;
}

function parseJsonlRecords(raw: string): RawLedgerEntry[] {
  const out: RawLedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as RawLedgerEntry);
      }
    } catch {
      // skip corrupt ledger line
    }
  }
  return out;
}

export async function loadLedgerClusters(
  ledgerArg: string | undefined,
  ws: WorkspaceStore | undefined,
  io: OuroborosCliIO,
): Promise<readonly LedgerFailureCluster[] | null> {
  if (!ledgerArg) return DEMO_CLUSTERS;
  if (!ws) {
    io.err("WorkspaceStore required for --ledger");
    return null;
  }
  const full = resolveOuroborosPath(ws, ledgerArg);
  const direct = await ws.readText(full);
  if (direct !== null) return mineLedgerFailureClusters(parseJsonlRecords(direct));
  const entries = await ws.listDir(full);
  const jsonlFiles = entries.filter((f) => f.endsWith(".jsonl")).sort(byCodeUnit);
  if (jsonlFiles.length === 0) {
    io.err(`No ledger .jsonl files found at ${ledgerArg}`);
    return null;
  }
  const records: RawLedgerEntry[] = [];
  for (const name of jsonlFiles) {
    const content = await ws.readText(`${full}/${name}`);
    if (content) records.push(...parseJsonlRecords(content));
  }
  return mineLedgerFailureClusters(records);
}

async function readVerifierFiles(
  paths: readonly string[],
  ws: WorkspaceStore,
  io: OuroborosCliIO,
): Promise<VerifierFileInput[] | null> {
  const files: VerifierFileInput[] = [];
  for (const p of paths) {
    const content = await ws.readText(resolveOuroborosPath(ws, p));
    if (content === null) {
      io.err(`Verifier file not found: ${p}`);
      return null;
    }
    files.push({ path: p, content });
  }
  return files;
}

export async function evaluateVerifierGate(
  args: readonly string[],
  deps: OuroborosCliDeps,
  io: OuroborosCliIO,
): Promise<{ readonly passed: boolean; readonly audit?: VerifierAuditSummary } | null> {
  const csv = flagVal(args, "--verifier-files");
  if (!csv) {
    if (
      flagVal(args, "--ledger") &&
      !args.includes("--demo") &&
      !args.includes("--weak-verifier")
    ) {
      io.err("--verifier-files is required when running against a real --ledger (fail closed)");
      return null;
    }
    return { passed: !args.includes("--weak-verifier") };
  }
  if (!deps.ws || !deps.auditVerifiers) {
    io.err("WorkspaceStore and CVDP auditor required for --verifier-files");
    return null;
  }
  const paths = csv
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (paths.length === 0) {
    io.err("--verifier-files must name at least one verifier file");
    return null;
  }
  const files = await readVerifierFiles(paths, deps.ws, io);
  if (!files) return null;
  const audit = deps.auditVerifiers(files);
  return { passed: audit.sound, audit };
}

function deltaFor(rec: Record<string, unknown>) {
  if (typeof rec.passRateDelta === "number") return rec.passRateDelta;
  if (typeof rec.delta === "number") return rec.delta;
  return Number.NaN;
}

export async function evaluateRatchetGate(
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
  const raw = await ws.readText(resolveOuroborosPath(ws, ratchetPath));
  if (raw === null) {
    io.err(`Ratchet file not found: ${ratchetPath}`);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      io.err(`Invalid JSON object in --ratchet-file ${ratchetPath}`);
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    const accepted = rec.accepted === true || rec.verdict === "accept";
    const delta = deltaFor(rec);
    return { accepted, delta };
  } catch {
    io.err(`Invalid JSON in --ratchet-file ${ratchetPath}`);
    return null;
  }
}

async function computeKernelSnapshot(
  paths: readonly string[],
  deps: OuroborosCliDeps,
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = Object.create(null);
  if (!deps.ws || !deps.sha256Hex) return out;
  for (const rel of paths) {
    if (rel === "__proto__" || rel === "constructor" || rel === "prototype") continue;
    const content = await deps.ws.readText(resolveOuroborosPath(deps.ws, rel));
    out[rel] = content === null ? null : deps.sha256Hex(content);
  }
  return out;
}

function parseLockfileJson(
  raw: string,
  lockPath: string,
  io: OuroborosCliIO,
): Record<string, string> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      io.err(`Invalid JSON object in --kernel-lock ${lockPath}`);
      return null;
    }
    return parsed as Record<string, string>;
  } catch {
    io.err(`Invalid JSON in --kernel-lock ${lockPath}`);
    return null;
  }
}

export async function evaluateKernelLock(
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
    const missing = CORE_KERNEL_LOCK_FILES.filter((p) => !snapshot[p]);
    const hasHasher = Boolean(deps.ws && deps.sha256Hex);
    return {
      integrity: {
        intact: !hasHasher || missing.length === 0,
        checkedCount: CORE_KERNEL_LOCK_FILES.length - missing.length,
        tamperedFiles: hasHasher ? missing : [],
      },
      snapshot,
    };
  }
  if (!deps.ws || !deps.sha256Hex) {
    io.err("WorkspaceStore and sha256Hex required for --kernel-lock");
    return null;
  }
  const raw = await deps.ws.readText(resolveOuroborosPath(deps.ws, lockPath));
  if (raw === null) {
    io.err(`Kernel lockfile not found: ${lockPath}`);
    return null;
  }
  const baseline = parseLockfileJson(raw, lockPath, io);
  if (!baseline) return null;
  const allPaths = [...new Set([...CORE_KERNEL_LOCK_FILES, ...Object.keys(baseline)])];
  const snapshot = await computeKernelSnapshot(allPaths, deps);
  return { integrity: verifyKernelIntegrity(baseline, snapshot), snapshot };
}
