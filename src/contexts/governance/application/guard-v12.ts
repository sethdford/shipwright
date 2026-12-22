/**
 * Pillar 2 (v12.0, ADR-0037): F2 application handlers for `shipwright guard ifc` and
 * `shipwright guard envelope` with strict CLI validation, NUL-delimited live git diff inspection,
 * live Z3 proofs, and null-safe v12 telemetry persistence.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  compileEnvelopeSoundnessSmt2,
  computeAssuranceEnvelope,
  type EnvelopeInput,
  shrinkEnvelopeMidRun,
} from "../domain/assurance-envelope";
import {
  compileIfcNonInterferenceSmt2,
  DEFAULT_PURPOSE_POLICY,
  endorseDatum,
  evaluateIfcFlow,
  type IntegrityLabel,
  type PrivilegedSink,
  VALID_INTEGRITY_LABELS,
  VALID_PRIVILEGED_SINKS,
} from "../domain/purpose-ifc";

export interface GuardV12IO {
  out(line: string): void;
  err(line: string): void;
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function bumpV12Telemetry(ws: WorkspaceStore | undefined, field: string): Promise<void> {
  if (!ws?.home) return;
  const path = `${ws.home}/.shipwright/v12-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      cur = parsed as Record<string, unknown>;
    }
  } catch {
    cur = {};
  }
  const prev =
    typeof cur[field] === "number" && Number.isFinite(cur[field]) ? (cur[field] as number) : 0;
  cur[field] = prev + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function proveSmtUnsat(
  ws: WorkspaceStore | undefined,
  smt2: string,
): Promise<{ readonly solver: "z3" | "unavailable"; readonly proved: boolean }> {
  if (!ws) return { solver: "unavailable", proved: false };
  const res = await ws.run(["z3", "-in"], { stdin: smt2, timeoutMs: 15_000 }).catch(() => ({
    exitCode: 127,
    stdout: "",
    stderr: "z3 unavailable",
    timedOut: false,
  }));
  const first = res.stdout.split(/\r?\n/).find((l) => l.trim() === "sat" || l.trim() === "unsat");
  if (!first) return { solver: "unavailable", proved: false };
  return { solver: "z3", proved: first.trim() === "unsat" };
}

export async function runGuardIfc(
  args: readonly string[],
  io: GuardV12IO,
  ws?: WorkspaceStore,
): Promise<number> {
  const json = args.includes("--json");
  const demo = args.includes("--demo");
  const rawSink = flagVal(args, "--sink") ?? (demo ? "git_push" : "");
  const rawLabel = flagVal(args, "--label") ?? (demo ? "untrusted" : "");
  if (!VALID_PRIVILEGED_SINKS.includes(rawSink as PrivilegedSink)) {
    io.err(`Invalid --sink '${rawSink}'. Allowed: ${VALID_PRIVILEGED_SINKS.join(", ")}`);
    return 2;
  }
  if (!VALID_INTEGRITY_LABELS.includes(rawLabel as IntegrityLabel)) {
    io.err(`Invalid --label '${rawLabel}'. Allowed: ${VALID_INTEGRITY_LABELS.join(", ")}`);
    return 2;
  }
  const sink = rawSink as PrivilegedSink;
  const label = rawLabel as IntegrityLabel;
  const endorseId = flagVal(args, "--endorse") ?? "";

  let datum = { id: "d1", source: demo ? "github-issue-body" : "cli", label };
  if (endorseId) datum = endorseDatum(datum, endorseId);

  const decision = evaluateIfcFlow(DEFAULT_PURPOSE_POLICY, [datum], sink);
  if (!decision.allowed) await bumpV12Telemetry(ws, "ifcFlowsDenied");
  const proof = await proveSmtUnsat(ws, compileIfcNonInterferenceSmt2(DEFAULT_PURPOSE_POLICY));
  const payload = { decision, proof };

  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `guard ifc [${wordFor(decision.allowed, "ALLOW", "DENY")}] (${decision.ruleId}): ${decision.reason} | Z3 non-interference=${wordFor(proof.proved, "PROVED_NON_INTERFERENT", proof.solver)}`,
  );
  return decision.allowed ? 0 : 2;
}

async function inspectLiveDiffStats(ws: WorkspaceStore | undefined): Promise<{
  readonly files: number;
  readonly loc: number;
  readonly paths: readonly string[];
} | null> {
  if (!ws) return null;
  const res = await ws
    .run(["git", "-c", "core.quotepath=false", "diff", "--numstat", "-z", "--no-renames", "HEAD"], {
      timeoutMs: 10_000,
    })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  if (res.exitCode !== 0 || !res.stdout) return null;
  const paths: string[] = [];
  let loc = 0;
  for (const record of res.stdout.split("\0")) {
    if (!record) continue;
    const [a, d, p] = record.split("\t");
    if (!p) continue;
    paths.push(p);
    loc += (Number.parseInt(a ?? "0", 10) || 0) + (Number.parseInt(d ?? "0", 10) || 0);
  }
  return paths.length > 0 ? { files: paths.length, loc, paths } : null;
}

async function resolveEnvelopeInput(
  args: readonly string[],
  ws?: WorkspaceStore,
): Promise<EnvelopeInput> {
  const demo = args.includes("--demo");
  const explicitPaths = flagVal(args, "--paths")
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const liveDiff = !demo && !explicitPaths ? await inspectLiveDiffStats(ws) : null;
  return {
    estimatedFiles: Number(flagVal(args, "--files") ?? (demo ? "4" : liveDiff?.files)),
    estimatedLocDelta: Number(flagVal(args, "--loc") ?? (demo ? "180" : liveDiff?.loc)),
    verifierSoundnessScore: Number(flagVal(args, "--verifier-score") ?? (demo ? "92" : undefined)),
    historicalFailureRate: Number(flagVal(args, "--fail-rate") ?? (demo ? "0.08" : undefined)),
    reversible: !args.includes("--irreversible"),
    touchesProtectedPaths: args.includes("--protected"),
    candidatePaths: explicitPaths ?? liveDiff?.paths,
  };
}

export async function runGuardEnvelope(
  args: readonly string[],
  io: GuardV12IO,
  ws?: WorkspaceStore,
): Promise<number> {
  const json = args.includes("--json");
  const input = await resolveEnvelopeInput(args, ws);
  const measured = [
    input.estimatedFiles,
    input.estimatedLocDelta,
    input.verifierSoundnessScore,
    input.historicalFailureRate,
  ];
  if (!measured.every(Number.isFinite)) {
    io.err(
      "✗ guard envelope needs --verifier-score, --fail-rate and a change to measure (uncommitted edits, or --files and --loc), or --demo",
    );
    return 2;
  }
  let envelope = computeAssuranceEnvelope(input);
  if (args.includes("--shrink-demo")) {
    envelope = shrinkEnvelopeMidRun(envelope, {
      unexpectedFilesTouched: 2,
      flakyTestDetected: true,
      specAmbiguitySpiked: false,
      protectedPathAttempted: false,
    });
  }
  await bumpV12Telemetry(ws, "envelopesComputed");
  const proof = await proveSmtUnsat(ws, compileEnvelopeSoundnessSmt2());
  const payload = { envelope, proof };
  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `guard envelope [${envelope.ceiling}] risk=${envelope.riskScore}/100 maxFiles=${envelope.maxFiles} maxLoc=${envelope.maxLocDelta} proofDepth=${envelope.requiredProofDepth} | Z3=${wordFor(proof.proved, "PROVED_ENVELOPE_SOUND", proof.solver)}`,
  );
  return envelope.ceiling === "DENY" ? 2 : 0;
}
