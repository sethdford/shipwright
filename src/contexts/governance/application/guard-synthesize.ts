/**
 * Shipwright v9.0 Pillar 4 (`arXiv:2612.19882`):
 * F2 companion application handler for `shipwright guard synthesize`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type LockedGuardContract,
  parseGuardProofResult,
  synthesizeVerifiedGuard,
} from "../domain/guard-synthesizer";

export interface GuardSynthesizeIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_CONTRACT: LockedGuardContract = {
  id: "demo_billing_guard",
  name: "Demo Billing Guard",
  maxSpendCents: 50_000,
  allowedRoleIds: [1, 2],
  forbiddenPiiFields: ["ssn", "credit_card"],
  requireSignedFence: true,
};

function parseSynthArgs(args: readonly string[]) {
  let contractFile = "";
  let outFile = "";
  let demo = false;
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--contract" && args[i + 1]) contractFile = args[++i] ?? "";
    else if (a === "--out" && args[i + 1]) outFile = args[++i] ?? "";
    else if (a === "--demo") demo = true;
    else if (a === "--json") json = true;
  }
  return { contractFile, outFile, demo, json };
}

async function loadContract(
  opts: ReturnType<typeof parseSynthArgs>,
  ws: WorkspaceStore,
  io: GuardSynthesizeIO,
): Promise<LockedGuardContract | null> {
  if (opts.demo) return DEMO_CONTRACT;
  if (!opts.contractFile) {
    io.err(
      "Usage: shipwright guard synthesize (--contract <policy.json> | --demo) [--out <guard.ts>] [--json]\n",
    );
    return null;
  }
  const raw = await ws.readText(opts.contractFile);
  if (raw === null) {
    io.err(`Contract file not found: ${opts.contractFile}\n`);
    return null;
  }
  return JSON.parse(raw) as LockedGuardContract;
}

async function recordGuardSynthTelemetry(ws: WorkspaceStore): Promise<void> {
  const path = `${ws.home}/.shipwright/v9-telemetry.json`;
  let prev: Record<string, unknown> = {};
  try {
    const raw = await ws.readText(path);
    if (raw) prev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    prev = {};
  }
  const next = {
    ...prev,
    guardsProvedZ3: (Number(prev.guardsProvedZ3 ?? 0) || 0) + 1,
    lastUpdatedAt: new Date().toISOString(),
  };
  await ws.writeText(path, `${JSON.stringify(next, null, 2)}\n`).catch(() => {});
}

/** Synthesizes a TypeScript runtime guard and proves it bypass-free via live Z3. */
export async function runGuardSynthesize(
  args: readonly string[],
  ws: WorkspaceStore,
  io: GuardSynthesizeIO,
): Promise<number> {
  const opts = parseSynthArgs(args);
  const contract = await loadContract(opts, ws, io);
  if (!contract) return 1;
  const bundle = synthesizeVerifiedGuard(contract);
  const smtPath = `${ws.home}/.shipwright/guard-synth-${contract.id}.smt2`;
  await ws.writeText(smtPath, bundle.smt2SoundnessProof);
  try {
    const z3Res = await ws.run(["z3", smtPath], { timeoutMs: 15_000 });
    const proof = parseGuardProofResult(contract.id, z3Res.stdout);
    if (proof.verdict === "PROVED_BYPASS_FREE") {
      await recordGuardSynthTelemetry(ws);
      if (opts.outFile) await ws.writeText(opts.outFile, bundle.tsGuardSource);
    }
    const payload = { ...bundle, proof };
    io.out(
      opts.json
        ? `${JSON.stringify(payload, null, 2)}\n`
        : `Guard ${bundle.guardFunctionName}: ${proof.verdict} (solver=${proof.solver})\n`,
    );
    return proof.verdict === "PROVED_BYPASS_FREE" ? 0 : 2;
  } finally {
    await ws.remove(smtPath);
  }
}
