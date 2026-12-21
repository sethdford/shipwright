/**
 * Pillar 2 (v12.0, ADR-0037): F2 application handlers for `shipwright guard ifc` and
 * `shipwright guard envelope` with live Z3 proofs, real git diff metrics, and v12 telemetry.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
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
    if (raw) cur = JSON.parse(raw) as Record<string, unknown>;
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
  const sink = (flagVal(args, "--sink") ?? (demo ? "git_push" : "edit_worktree")) as PrivilegedSink;
  const label = (flagVal(args, "--label") ?? (demo ? "untrusted" : "trusted")) as IntegrityLabel;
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
      : `guard ifc [${decision.allowed ? "ALLOW" : "DENY"}] (${decision.ruleId}): ${decision.reason} | Z3 non-interference=${proof.proved ? "PROVED_NON_INTERFERENT" : proof.solver}`,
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
    .run(["git", "diff", "--numstat", "HEAD"], { timeoutMs: 10_000 })
    .catch(() => ({
      exitCode: 1,
      stdout: "",
      stderr: "",
      timedOut: false,
    }));
  if (res.exitCode !== 0 || !res.stdout.trim()) return null;
  const paths: string[] = [];
  let loc = 0;
  for (const line of res.stdout.trim().split(/\r?\n/)) {
    const [a, d, p] = line.split("\t");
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
  const liveDiff = !demo && !flagVal(args, "--files") ? await inspectLiveDiffStats(ws) : null;
  return {
    estimatedFiles: Number(
      flagVal(args, "--files") ?? (liveDiff ? String(liveDiff.files) : demo ? "4" : "2"),
    ),
    estimatedLocDelta: Number(
      flagVal(args, "--loc") ?? (liveDiff ? String(liveDiff.loc) : demo ? "180" : "80"),
    ),
    verifierSoundnessScore: Number(flagVal(args, "--verifier-score") ?? (demo ? "92" : "95")),
    historicalFailureRate: Number(flagVal(args, "--fail-rate") ?? (demo ? "0.08" : "0.05")),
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
  let envelope = computeAssuranceEnvelope(await resolveEnvelopeInput(args, ws));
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
      : `guard envelope [${envelope.ceiling}] risk=${envelope.riskScore}/100 maxFiles=${envelope.maxFiles} maxLoc=${envelope.maxLocDelta} proofDepth=${envelope.requiredProofDepth} | Z3=${proof.proved ? "PROVED_ENVELOPE_SOUND" : proof.solver}`,
  );
  return envelope.ceiling === "DENY" ? 2 : 0;
}
