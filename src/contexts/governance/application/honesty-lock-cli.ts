/**
 * Shipwright v13.0 Pillar 1 (ADR-0038): F2 CLI handler for `shipwright guard lock`.
 *
 * Commands:
 *   shipwright guard lock create --spec <file> --governs <file> [--out <lock.json>] [--json]
 *   shipwright guard lock verify --lock <lock.json> [--json]
 *   shipwright guard lock arms --prereg <file> --results <file> [--json]
 *   shipwright guard lock --demo [--json]
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  auditPreregArms,
  createSpecLockRecord,
  type SpecLockRecord,
  verifySpecLock,
} from "../domain/spec-lock-honesty";

export interface GuardLockIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_PREREG = [
  "# Pre-Registered Evaluation",
  "```prereg-arms",
  "A1 | Strict v12 Pre-PR gate catches satisficing + protected path traversal",
  "A2 | Zero-bash CLI router executes all 100 ported commands cleanly",
  "A3 | Unseeded baseline arm (expected dead)",
  "```",
].join("\n");

const DEMO_RESULTS = [
  "# Evaluation Results",
  "```results-verdicts",
  "A1 | alive | 10/10 red-team mutations killed, 0% FPR",
  "A2 | alive | 100/100 commands retired with 0 bash command LOC",
  "A3 | dead  | baseline converged to duplicate clones (Jaccard 1.0); refuted",
  "```",
].join("\n");

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function resolvePath(ws: WorkspaceStore, p: string): string {
  return p.startsWith("/") ? p : `${ws.cwd}/${p}`;
}

async function bumpV13Telemetry(ws: WorkspaceStore | undefined, field: string): Promise<void> {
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
  const prev =
    typeof cur[field] === "number" && Number.isFinite(cur[field]) ? (cur[field] as number) : 0;
  cur[field] = prev + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function computeFileSha256(ws: WorkspaceStore, path: string): Promise<string | null> {
  const full = resolvePath(ws, path);
  const content = await ws.readText(full);
  if (content === null) return null;
  const res = await ws.run(["sha256sum", full], { timeoutMs: 5_000 }).catch(() => ({
    exitCode: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
  }));
  const hex = res.exitCode === 0 ? res.stdout.trim().split(/\s+/)[0] : null;
  return hex && /^[a-f0-9]{64}$/i.test(hex) ? hex : null;
}

async function handleLockCreate(
  args: readonly string[],
  io: GuardLockIO,
  ws: WorkspaceStore,
): Promise<number> {
  const specPath = flagVal(args, "--spec");
  const governsPath = flagVal(args, "--governs");
  if (!specPath || !governsPath) {
    io.err(
      "Usage: shipwright guard lock create --spec <file> --governs <file> [--out <lock.json>] [--json]",
    );
    return 2;
  }
  const sha = await computeFileSha256(ws, specPath);
  if (!sha) {
    io.err(`Cannot hash spec file '${specPath}'`);
    return 2;
  }
  const lockCommit = flagVal(args, "--commit");
  const record = createSpecLockRecord({
    specPath,
    governsPath,
    specSha256: sha,
    createdAt: new Date().toISOString(),
    ...(lockCommit ? { lockCommit } : {}),
  });
  const outPath = flagVal(args, "--out") ?? `${specPath}.lock.json`;
  await ws.writeText(resolvePath(ws, outPath), `${JSON.stringify(record, null, 2)}\n`);
  await bumpV13Telemetry(ws, "specLocksCreated");
  io.out(
    args.includes("--json")
      ? JSON.stringify({ lock: record, writtenTo: outPath }, null, 2)
      : `Created ${record.anchorLevel} lock ${record.lockId} -> ${outPath}`,
  );
  return 0;
}

async function readCommitFiles(
  ws: WorkspaceStore,
  commit: string | undefined,
): Promise<readonly string[] | undefined> {
  if (!commit) return undefined;
  const r = await ws
    .run(["git", "show", "--pretty=format:", "--name-only", commit], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  if (r.exitCode !== 0) return undefined;
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function handleLockVerify(
  args: readonly string[],
  io: GuardLockIO,
  ws: WorkspaceStore,
): Promise<number> {
  const lockPath = flagVal(args, "--lock");
  if (!lockPath) {
    io.err("Usage: shipwright guard lock verify --lock <lock.json> [--json]");
    return 2;
  }
  const raw = await ws.readText(resolvePath(ws, lockPath));
  if (raw === null) {
    io.err(`Lockfile not found: ${lockPath}`);
    return 2;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    io.err(`Invalid JSON in lockfile ${lockPath}`);
    return 2;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    io.err(`Invalid lock object in ${lockPath}`);
    return 2;
  }
  const lock = parsed as SpecLockRecord;
  const currentSpecSha256 =
    typeof lock.specPath === "string" ? await computeFileSha256(ws, lock.specPath) : null;
  const lockCommitFiles = await readCommitFiles(ws, lock.lockCommit);
  const verdict = verifySpecLock({ lock, currentSpecSha256, lockCommitFiles });
  await bumpV13Telemetry(ws, "specLocksVerified");
  io.out(
    args.includes("--json")
      ? JSON.stringify(verdict, null, 2)
      : `guard lock [${verdict.valid ? "PASS" : "FAIL"}] (${verdict.status}): ${verdict.reasons.join("; ")}`,
  );
  return verdict.valid ? 0 : 2;
}

async function handleLockArms(
  args: readonly string[],
  io: GuardLockIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const demo = args.includes("--demo");
  const preregPath = flagVal(args, "--prereg");
  const resultsPath = flagVal(args, "--results");
  let prereg = demo ? DEMO_PREREG : null;
  let results = demo ? DEMO_RESULTS : null;
  if (!demo) {
    if (!ws || !preregPath || !resultsPath) {
      io.err("Usage: shipwright guard lock arms --prereg <file> --results <file> [--json]");
      return 2;
    }
    prereg = await ws.readText(resolvePath(ws, preregPath));
    results = await ws.readText(resolvePath(ws, resultsPath));
    if (prereg === null || results === null) {
      io.err("Could not read --prereg or --results file");
      return 2;
    }
  }
  const audit = auditPreregArms(prereg ?? "", results ?? "");
  await bumpV13Telemetry(ws, "preregArmsAudited");
  io.out(
    args.includes("--json")
      ? JSON.stringify(audit, null, 2)
      : `guard lock arms [${audit.passed ? "PASS" : "FAIL"}]: ${audit.answeredCount}/${audit.declaredCount} arms accounted (alive=${audit.counts.alive}, dead=${audit.counts.dead}, void=${audit.counts.void}, inconclusive=${audit.counts.inconclusive})`,
  );
  return audit.passed ? 0 : 2;
}

export async function runGuardLock(
  args: readonly string[],
  io: GuardLockIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const sub = args[0];
  if (args.includes("--demo") && (!sub || sub.startsWith("--"))) {
    return handleLockArms(["--demo", ...args], io, ws);
  }
  if (sub === "arms") return handleLockArms(args.slice(1), io, ws);
  if (!ws) {
    io.err("WorkspaceStore required for guard lock create/verify");
    return 2;
  }
  if (sub === "create") return handleLockCreate(args.slice(1), io, ws);
  if (sub === "verify") return handleLockVerify(args.slice(1), io, ws);
  io.err("Usage: shipwright guard lock <create|verify|arms|--demo> [options]");
  return 2;
}
