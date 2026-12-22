/**
 * Shipwright v13.0 Pillar 1 (ADR-0038): F2 CLI handler for `shipwright guard lock`.
 *
 * Red-team hardened (C1, C2):
 *  - Rejects path traversal (`..`), absolute escapes outside `ws.cwd`, and NUL bytes.
 *  - Validates `lockCommit` against strict `/^[0-9a-f]{7,40}$/i` and passes `--end-of-options`
 *    + `--` to `git show` so untrusted lockfiles can NEVER inject `--output=` or `--pretty=`.
 *  - Passes `--` to `sha256sum` and strips GNU leading `\` on escaped filenames.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  auditPreregArms,
  createSpecLockRecord,
  normalizeRepoRelPath,
  type SpecLockRecord,
  verifySpecLock,
} from "../domain/spec-lock-honesty";

export interface GuardLockIO {
  out(line: string): void;
  err(line: string): void;
}

const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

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
  return idx >= 0 && args[idx + 1] !== undefined ? args[idx + 1] : undefined;
}

function resolveSafePath(ws: WorkspaceStore, raw: string): string | null {
  const norm = normalizeRepoRelPath(raw);
  if (!norm) return null;
  return `${ws.cwd}/${norm}`;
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

async function computeFileSha256(ws: WorkspaceStore, relPath: string): Promise<string | null> {
  const full = resolveSafePath(ws, relPath);
  if (!full) return null;
  const content = await ws.readText(full);
  if (content === null) return null;
  const res = await ws.run(["sha256sum", "--", full], { timeoutMs: 5_000 }).catch(() => ({
    exitCode: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
  }));
  const rawToken = res.exitCode === 0 ? res.stdout.trim().split(/\s+/)[0] : undefined;
  const hex = rawToken?.startsWith("\\") ? rawToken.slice(1) : rawToken;
  return hex && /^[a-f0-9]{64}$/i.test(hex) ? hex.toLowerCase() : null;
}

function validateCreateArgs(args: readonly string[]):
  | {
      readonly specPath: string;
      readonly governsPath: string;
      readonly outRel: string;
      readonly lockCommit?: string;
    }
  | string {
  const specPath = normalizeRepoRelPath(flagVal(args, "--spec"));
  const governsPath = normalizeRepoRelPath(flagVal(args, "--governs"));
  if (!specPath || !governsPath) {
    return "Usage: shipwright guard lock create --spec <repo-rel-file> --governs <repo-rel-file> [--commit <sha>] [--out <lock.json>] [--json]";
  }
  const lockCommit = flagVal(args, "--commit");
  if (lockCommit !== undefined && !GIT_SHA_RE.test(lockCommit)) {
    return `Invalid --commit SHA '${lockCommit}' (expected 7..40 hex chars)`;
  }
  const outRel = normalizeRepoRelPath(
    flagVal(args, "--out") ?? flagVal(args, "--lock") ?? `${specPath}.lock.json`,
  );
  if (!outRel) return "Invalid --out path (must be repo-relative without traversal)";
  return { specPath, governsPath, outRel, ...(lockCommit ? { lockCommit } : {}) };
}

async function handleLockCreate(
  args: readonly string[],
  io: GuardLockIO,
  ws: WorkspaceStore,
): Promise<number> {
  const parsed = validateCreateArgs(args);
  if (typeof parsed === "string") {
    io.err(parsed);
    return 2;
  }
  const sha = await computeFileSha256(ws, parsed.specPath);
  if (!sha) {
    io.err(`Cannot hash spec file '${parsed.specPath}'`);
    return 2;
  }
  const record = createSpecLockRecord({
    specPath: parsed.specPath,
    governsPath: parsed.governsPath,
    specSha256: sha,
    createdAt: new Date().toISOString(),
    ...(parsed.lockCommit ? { lockCommit: parsed.lockCommit } : {}),
  });
  await ws.writeText(`${ws.cwd}/${parsed.outRel}`, `${JSON.stringify(record, null, 2)}\n`);
  await bumpV13Telemetry(ws, "specLocksCreated");
  io.out(
    args.includes("--json")
      ? JSON.stringify({ lock: record, writtenTo: parsed.outRel }, null, 2)
      : `Created ${record.anchorLevel} lock ${record.lockId} -> ${parsed.outRel}`,
  );
  return 0;
}

async function readCommitFiles(
  ws: WorkspaceStore,
  commit: unknown,
): Promise<readonly string[] | undefined> {
  if (typeof commit !== "string" || !GIT_SHA_RE.test(commit)) return undefined;
  const r = await ws
    .run(["git", "show", "--pretty=format:", "--name-only", "--end-of-options", commit, "--"], {
      timeoutMs: 5_000,
    })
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
  const fullLock = lockPath ? resolveSafePath(ws, lockPath) : null;
  if (!lockPath || !fullLock) {
    io.err("Usage: shipwright guard lock verify --lock <repo-rel-lock.json> [--json]");
    return 2;
  }
  const raw = await ws.readText(fullLock);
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
      : `guard lock [${wordFor(verdict.valid, "PASS", "FAIL")}] (${verdict.status}): ${verdict.reasons.join("; ")}`,
  );
  return verdict.valid ? 0 : 2;
}

async function handleLockArms(
  args: readonly string[],
  io: GuardLockIO,
  ws?: WorkspaceStore,
): Promise<number> {
  const demo = args.includes("--demo");
  let prereg = demo ? DEMO_PREREG : null;
  let results = demo ? DEMO_RESULTS : null;
  if (!demo) {
    const preregArg = flagVal(args, "--prereg");
    const resultsArg = flagVal(args, "--results");
    const preregFull = ws && preregArg ? resolveSafePath(ws, preregArg) : null;
    const resultsFull = ws && resultsArg ? resolveSafePath(ws, resultsArg) : null;
    if (!ws || !preregFull || !resultsFull) {
      io.err(
        "Usage: shipwright guard lock arms --prereg <repo-rel-file> --results <repo-rel-file> [--json]",
      );
      return 2;
    }
    prereg = await ws.readText(preregFull);
    results = await ws.readText(resultsFull);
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
      : `guard lock arms [${wordFor(audit.passed, "PASS", "FAIL")}]: ${audit.answeredCount}/${audit.declaredCount} arms accounted (alive=${audit.counts.alive}, dead=${audit.counts.dead}, void=${audit.counts.void}, inconclusive=${audit.counts.inconclusive})`,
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
