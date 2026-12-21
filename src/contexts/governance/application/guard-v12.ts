/**
 * Pillar 2 (v12.0, ADR-0037): F2 application handlers for `shipwright guard ifc` and
 * `shipwright guard envelope`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  compileEnvelopeSoundnessSmt2,
  computeAssuranceEnvelope,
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
  const proof = await proveSmtUnsat(ws, compileIfcNonInterferenceSmt2(DEFAULT_PURPOSE_POLICY));
  const payload = { decision, proof };

  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `guard ifc [${decision.allowed ? "ALLOW" : "DENY"}] (${decision.ruleId}): ${decision.reason} | Z3 non-interference=${proof.proved ? "PROVED_NON_INTERFERENT" : proof.solver}`,
  );
  return decision.allowed ? 0 : 2;
}

function parseEnvelopeInput(args: readonly string[]) {
  const demo = args.includes("--demo");
  return {
    estimatedFiles: Number(flagVal(args, "--files") ?? (demo ? "4" : "2")),
    estimatedLocDelta: Number(flagVal(args, "--loc") ?? (demo ? "180" : "80")),
    verifierSoundnessScore: Number(flagVal(args, "--verifier-score") ?? (demo ? "92" : "95")),
    historicalFailureRate: Number(flagVal(args, "--fail-rate") ?? (demo ? "0.08" : "0.05")),
    reversible: !args.includes("--irreversible"),
    touchesProtectedPaths: args.includes("--protected"),
  };
}

export async function runGuardEnvelope(
  args: readonly string[],
  io: GuardV12IO,
  ws?: WorkspaceStore,
): Promise<number> {
  const json = args.includes("--json");
  let envelope = computeAssuranceEnvelope(parseEnvelopeInput(args));
  if (args.includes("--shrink-demo")) {
    envelope = shrinkEnvelopeMidRun(envelope, {
      unexpectedFilesTouched: 2,
      flakyTestDetected: true,
      specAmbiguitySpiked: false,
      protectedPathAttempted: false,
    });
  }
  const proof = await proveSmtUnsat(ws, compileEnvelopeSoundnessSmt2());
  const payload = { envelope, proof };
  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `guard envelope [${envelope.ceiling}] risk=${envelope.riskScore}/100 maxFiles=${envelope.maxFiles} maxLoc=${envelope.maxLocDelta} proofDepth=${envelope.requiredProofDepth} | Z3=${proof.proved ? "PROVED_ENVELOPE_SOUND" : proof.solver}`,
  );
  return envelope.ceiling === "DENY" ? 2 : 0;
}
