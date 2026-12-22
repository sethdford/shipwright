/**
 * Shipwright v18.0 Pillar 2 (ADR-0043): F2 runner for `shipwright zk --circuit`.
 *
 * Compiles & invokes zero-crate Rust `zk-prover-rs` (255-bit Pedersen homomorphic
 * conservation proofs + CDS 1-out-of-2 OR bit-range SLO proofs) with Linux Full RELRO + PIE.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";

export interface ZkCircuitIO {
  out(line: string): void;
  err(line: string): void;
}

async function isExec(ws: WorkspaceStore, p: string): Promise<boolean> {
  const r = await ws
    .run(["test", "-x", p], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0;
}

async function isLinux(ws: WorkspaceStore): Promise<boolean> {
  const r = await ws
    .run(["uname", "-s"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0 && r.stdout.trim() === "Linux";
}

async function isFreshExec(ws: WorkspaceStore, bin: string, src: string): Promise<boolean> {
  if (!(await isExec(ws, bin))) return false;
  const newer = await ws
    .run(["test", src, "-nt", bin], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return newer.exitCode !== 0;
}

export async function resolveZkProverBinary(ws: WorkspaceStore): Promise<string | null> {
  const root = ws.packageRoot ?? ws.cwd;
  const src = `${root}/native/zk-prover-rs/src/main.rs`;
  const prebuilt = `${root}/native/zk-prover-rs/target/release/zk-prover-rs`;
  if (await isFreshExec(ws, prebuilt, src)) return prebuilt;
  const targetDir = ws.home
    ? `${ws.home}/.shipwright/native-target/zk-prover-rs`
    : `${root}/native/zk-prover-rs/target`;
  const cached = `${targetDir}/release/zk-prover-rs`;
  if (ws.home && (await isFreshExec(ws, cached, src))) return cached;
  const manifest = `${root}/native/zk-prover-rs/Cargo.toml`;
  const baseArgs = [
    "cargo",
    "build",
    "--release",
    "--manifest-path",
    manifest,
    "--target-dir",
    targetDir,
  ];
  const argv = (await isLinux(ws))
    ? ["env", "RUSTFLAGS=-C relocation-model=pic -C link-arg=-Wl,-z,relro,-z,now", ...baseArgs]
    : baseArgs;
  const build = await ws
    .run(argv, { timeoutMs: 90_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return build.exitCode === 0 ? cached : null;
}

async function bumpV18ZkCircuitTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v18-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  let cur: Record<string, unknown> = {};
  if (raw) {
    try {
      const p = JSON.parse(raw) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) cur = p as Record<string, unknown>;
    } catch {
      cur = {};
    }
  }
  cur.zkCircuitsProved = (typeof cur.zkCircuitsProved === "number" ? cur.zkCircuitsProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  const val = idx >= 0 ? args[idx + 1] : undefined;
  return val && !val.startsWith("--") ? val : undefined;
}

type ArgvBuild =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly err: string };

function buildProveCircuitArgv(args: readonly string[]): ArgvBuild {
  const out = flagVal(args, "--out");
  const tail = out ? ["--out", out] : [];
  if (args.includes("--prove-slo") || args.includes("--observed") || args.includes("--limit")) {
    const obs = flagVal(args, "--observed");
    const lim = flagVal(args, "--limit");
    return obs && lim
      ? { ok: true, argv: ["--prove-slo", "--observed", obs, "--limit", lim, ...tail] }
      : { ok: false, err: "--prove-slo requires both --observed and --limit" };
  }
  const debits = flagVal(args, "--debits");
  const credits = flagVal(args, "--credits");
  if (!debits || !credits)
    return { ok: false, err: "--debits and --credits must both be provided" };
  return { ok: true, argv: ["--prove-balance", "--debits", debits, "--credits", credits, ...tail] };
}

function buildCircuitArgv(args: readonly string[]): ArgvBuild {
  if (args.includes("--verify-circuit")) {
    const f = flagVal(args, "--verify-circuit");
    return f
      ? { ok: true, argv: ["--verify", f] }
      : { ok: false, err: "--verify-circuit requires a file path" };
  }
  if (args.includes("--verify-slo")) {
    const f = flagVal(args, "--verify-slo");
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
  const bin = await resolveZkProverBinary(ws);
  if (!bin) return emitCircuitFail(io, json, "zk-prover-rs unavailable");
  const run = await ws
    .run([bin, ...built.argv], { timeoutMs: 25_000 })
    .catch(() => ({ exitCode: 2, stdout: "", stderr: "exec failed", timedOut: false }));
  let parsed: Record<string, unknown> = { PASS: false };
  try {
    parsed = JSON.parse(run.stdout.trim()) as Record<string, unknown>;
  } catch {
    parsed = { PASS: false, error: run.stderr.trim() || "invalid json" };
  }
  const passed = run.exitCode === 0 && parsed.PASS === true;
  if (passed) await bumpV18ZkCircuitTelemetry(ws);
  io.out(
    json
      ? JSON.stringify({ schema: "zk-circuit-report-1", passed, ...parsed }, null, 2)
      : `zk --circuit [${wordFor(passed, "PASS", "FAIL")}]: curve=secp256k1 groupBits=256 rangeBits=24 ok=${String(parsed.pedersenBalanceProved ?? parsed.verified ?? false)}`,
  );
  return passed ? 0 : 2;
}
