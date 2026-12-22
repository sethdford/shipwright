/**
 * Shipwright v18.0 Pillar 2 (ADR-0043): F2 runner for `shipwright zk --circuit`.
 *
 * Compiles & invokes zero-crate Rust `zk-prover-rs` (255-bit Pedersen homomorphic
 * conservation proofs + CDS 1-out-of-2 OR bit-range SLO proofs) with Linux Full RELRO + PIE.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";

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

export async function resolveZkProverBinary(ws: WorkspaceStore): Promise<string | null> {
  const root = ws.packageRoot ?? ws.cwd;
  const prebuilt = `${root}/native/zk-prover-rs/target/release/zk-prover-rs`;
  if (await isExec(ws, prebuilt)) return prebuilt;
  const targetDir = ws.home
    ? `${ws.home}/.shipwright/native-target/zk-prover-rs`
    : `${root}/native/zk-prover-rs/target`;
  const cached = `${targetDir}/release/zk-prover-rs`;
  if (ws.home && (await isExec(ws, cached))) return cached;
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
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function buildCircuitArgv(args: readonly string[]): readonly string[] {
  const verifyFile = flagVal(args, "--verify-circuit");
  if (verifyFile) return ["--verify", verifyFile];
  const debits = flagVal(args, "--debits");
  const credits = flagVal(args, "--credits");
  if (debits && credits) {
    const out = flagVal(args, "--out");
    return [
      "--prove-balance",
      "--debits",
      debits,
      "--credits",
      credits,
      ...(out ? ["--out", out] : []),
    ];
  }
  return ["--self-test"];
}

export async function runZkCircuitMode(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCircuitIO,
): Promise<number> {
  const bin = await resolveZkProverBinary(ws);
  if (!bin) {
    io.out(
      json
        ? JSON.stringify({
            schema: "zk-circuit-report-1",
            passed: false,
            error: "zk-prover-rs unavailable",
          })
        : "zk --circuit [FAIL]: zk-prover-rs unavailable",
    );
    return 2;
  }
  const run = await ws
    .run([bin, ...buildCircuitArgv(args)], { timeoutMs: 25_000 })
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
      : `zk --circuit [${passed ? "PASS" : "FAIL"}]: groupBits=255 pedersenBalance=${String(parsed.pedersenBalanceProved ?? parsed.verified ?? false)}`,
  );
  return passed ? 0 : 2;
}
