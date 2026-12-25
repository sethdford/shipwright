/**
 * Shipwright v18.0 Pillar 2 (ADR-0043): F2 runner for `shipwright zk --circuit`.
 *
 * Compiles & invokes zero-crate Rust `zk-prover-rs` (255-bit Pedersen homomorphic
 * conservation proofs + CDS 1-out-of-2 OR bit-range SLO proofs) with Linux Full RELRO + PIE.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import { runNative } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";

export interface ZkCircuitIO {
  out(line: string): void;
  err(line: string): void;
}

type ArgvBuild =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly err: string };

function buildProveCircuitArgv(args: readonly string[]): ArgvBuild {
  const out = optionValue(args, "--out");
  const tail = out ? ["--out", out] : [];
  if (args.includes("--prove-slo") || args.includes("--observed") || args.includes("--limit")) {
    const obs = optionValue(args, "--observed");
    const lim = optionValue(args, "--limit");
    return obs && lim
      ? { ok: true, argv: ["--prove-slo", "--observed", obs, "--limit", lim, ...tail] }
      : { ok: false, err: "--prove-slo requires both --observed and --limit" };
  }
  const debits = optionValue(args, "--debits");
  const credits = optionValue(args, "--credits");
  if (!debits || !credits)
    return { ok: false, err: "--debits and --credits must both be provided" };
  return { ok: true, argv: ["--prove-balance", "--debits", debits, "--credits", credits, ...tail] };
}

function buildCircuitArgv(args: readonly string[]): ArgvBuild {
  if (args.includes("--verify-circuit")) {
    const f = optionValue(args, "--verify-circuit");
    return f
      ? { ok: true, argv: ["--verify", f] }
      : { ok: false, err: "--verify-circuit requires a file path" };
  }
  if (args.includes("--verify-slo")) {
    const f = optionValue(args, "--verify-slo");
    return f
      ? { ok: true, argv: ["--verify-slo", f] }
      : { ok: false, err: "--verify-slo requires a file path" };
  }
  if (
    args.includes("--prove-slo") ||
    args.includes("--observed") ||
    args.includes("--limit") ||
    args.includes("--debits") ||
    args.includes("--credits")
  ) {
    return buildProveCircuitArgv(args);
  }
  return { ok: true, argv: ["--self-test"] };
}

function emitCircuitFail(io: ZkCircuitIO, json: boolean, error: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "zk-circuit-report-1", passed: false, error })
      : `zk --circuit [FAIL]: ${error}`,
  );
  return 2;
}

export async function runZkCircuitMode(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCircuitIO,
): Promise<number> {
  const built = buildCircuitArgv(args);
  if (!built.ok) return emitCircuitFail(io, json, built.err);
  const run = await runNative(ws, "zk-prover-rs", built.argv, 25_000);
  if (run.exitCode === 127) return emitCircuitFail(io, json, "zk-prover-rs unavailable");
  let parsed: Record<string, unknown> = { PASS: false };
  try {
    parsed = JSON.parse(run.stdout.trim()) as Record<string, unknown>;
  } catch {
    parsed = { PASS: false, error: run.stderr.trim() || "invalid json" };
  }
  const passed = run.exitCode === 0 && parsed.PASS === true;
  if (passed) await addCounts(ws, "v18", { zkCircuitsProved: 1 });
  io.out(
    json
      ? JSON.stringify({ schema: "zk-circuit-report-1", passed, ...parsed }, null, 2)
      : `zk --circuit [${wordFor(passed, "PASS", "FAIL")}]: curve=secp256k1 groupBits=256 rangeBits=24 ok=${String(parsed.pedersenBalanceProved ?? parsed.verified ?? false)}`,
  );
  return passed ? 0 : 2;
}
