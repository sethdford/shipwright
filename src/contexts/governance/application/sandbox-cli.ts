/**
 * Shipwright v14.0 Pillar 5 (ADR-0039): F2 CLI handler for `shipwright guard sandbox`.
 *
 * Runs the zero-crate Rust Linux `seccomp-bpf` kernel sandbox (`native/sandbox-rs`),
 * dumps the exact cBPF bytecode, formally proves it leak-free via live Z3 `QF_BV`
 * across all 2^96 `(arch, nr, arg0)` inputs, and supports `--exec -- <cmd>` execution.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  compileBpfToZ3Smt2,
  parseBpfDump,
  parseSandboxSelfTestOutput,
} from "../domain/seccomp-bpf";

export interface SandboxIO {
  out(line: string): void;
  err(line: string): void;
}

async function bumpV14SandboxTelemetry(ws: WorkspaceStore, bpfProved: boolean): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v14-telemetry.json`;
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
  const prevSelf = typeof cur.sandboxSelfTestsPassed === "number" ? cur.sandboxSelfTestsPassed : 0;
  const prevBpf = typeof cur.seccompBpfProved === "number" ? cur.seccompBpfProved : 0;
  cur.sandboxSelfTestsPassed = prevSelf + 1;
  cur.seccompBpfProved = prevBpf + (bpfProved ? 1 : 0);
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function isExec(ws: WorkspaceStore, p: string): Promise<boolean> {
  const r = await ws
    .run(["test", "-x", p], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0;
}

async function isLinuxHost(ws: WorkspaceStore): Promise<boolean> {
  const r = await ws
    .run(["uname", "-s"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  return r.exitCode === 0 && r.stdout.trim() === "Linux";
}

async function resolveSandboxBinary(
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly binaryPath: string }
  | { readonly ok: false; readonly binaryPath: string; readonly stderr: string }
> {
  const root = ws.packageRoot ?? ws.cwd;
  const prebuilt = `${root}/native/sandbox-rs/target/release/sandbox-rs`;
  if (await isExec(ws, prebuilt)) return { ok: true, binaryPath: prebuilt };
  const targetDir = ws.home
    ? `${ws.home}/.shipwright/native-target/sandbox-rs`
    : `${root}/native/sandbox-rs/target`;
  const cached = `${targetDir}/release/sandbox-rs`;
  if (ws.home && (await isExec(ws, cached))) return { ok: true, binaryPath: cached };
  const manifest = `${root}/native/sandbox-rs/Cargo.toml`;
  const baseArgs = [
    "cargo",
    "build",
    "--release",
    "--manifest-path",
    manifest,
    "--target-dir",
    targetDir,
  ];
  const argv = (await isLinuxHost(ws))
    ? ["env", "RUSTFLAGS=-C relocation-model=pic -C link-arg=-Wl,-z,relro,-z,now", ...baseArgs]
    : baseArgs;
  const build = await ws
    .run(argv, { timeoutMs: 90_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "cargo unavailable", timedOut: false }));
  if (build.exitCode !== 0) {
    return { ok: false, binaryPath: cached, stderr: build.stderr.trim() || "cargo build failed" };
  }
  return { ok: true, binaryPath: cached };
}

async function execSandboxBinary(
  ws: WorkspaceStore,
  cliArgs: readonly string[],
): Promise<{
  readonly binaryPath: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const resolved = await resolveSandboxBinary(ws);
  if (!resolved.ok) {
    return { binaryPath: resolved.binaryPath, exitCode: 127, stdout: "", stderr: resolved.stderr };
  }
  const run = await ws
    .run([resolved.binaryPath, ...cliArgs], { timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "exec failed", timedOut: false }));
  return {
    binaryPath: resolved.binaryPath,
    exitCode: run.exitCode,
    stdout: run.stdout,
    stderr: run.stderr,
  };
}

function parseZ3BpfResult(
  instructions: number,
  exitCode: number,
  stdout: string,
  stderr: string,
): {
  readonly proved: boolean;
  readonly instructions: number;
  readonly verdict: "PROVED_UNSAT" | "BYPASS_SAT" | "ERROR";
  readonly detail: string;
} {
  const hasErr = /\(error\b/i.test(stdout) || /\(error\b/i.test(stderr);
  const first = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l === "unsat" || l === "sat" || l === "unknown");
  if (exitCode === 0 && first === "unsat" && !hasErr) {
    return {
      proved: true,
      instructions,
      verdict: "PROVED_UNSAT",
      detail: `Z3 QF_BV proved all ${instructions} cBPF instructions leak-free across 2^96 (arch,nr,arg0) inputs.`,
    };
  }
  return {
    proved: false,
    instructions,
    verdict: first === "sat" && !hasErr ? "BYPASS_SAT" : "ERROR",
    detail: (stderr || stdout).trim().slice(0, 240) || `Z3 exited ${exitCode}`,
  };
}

async function verifyBpfWithZ3(ws: WorkspaceStore) {
  const dumpRun = await execSandboxBinary(ws, ["--dump-bpf"]);
  const dump = dumpRun.exitCode === 0 ? parseBpfDump(dumpRun.stdout) : null;
  if (!dump) {
    return {
      proved: false,
      instructions: 0,
      verdict: "ERROR" as const,
      detail: "Failed to dump BPF bytecode",
    };
  }
  const smt = compileBpfToZ3Smt2(dump);
  if (!smt) {
    return {
      proved: false,
      instructions: dump.instructions.length,
      verdict: "ERROR" as const,
      detail: "Invalid cBPF graph",
    };
  }
  const z3 = await ws
    .run(["z3", "-in", "-smt2"], { stdin: smt, timeoutMs: 10_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "z3 unavailable", timedOut: false }));
  return parseZ3BpfResult(dump.instructions.length, z3.exitCode, z3.stdout, z3.stderr);
}

async function handleSandboxExec(
  args: readonly string[],
  execIdx: number,
  hermetic: boolean,
  ws: WorkspaceStore,
  io: SandboxIO,
): Promise<number> {
  const rest = args.slice(execIdx + 1);
  const cmd = rest[0] === "--" ? rest.slice(1) : rest;
  if (cmd.length === 0) {
    io.err("Usage: shipwright guard sandbox [--hermetic] --exec -- <cmd> [args...]");
    return 1;
  }
  const prefix = hermetic ? ["--hermetic", "--exec", "--"] : ["--exec", "--"];
  const res = await execSandboxBinary(ws, [...prefix, ...cmd]);
  if (res.stdout) io.out(res.stdout.trimEnd());
  if (res.stderr) io.err(res.stderr.trimEnd());
  return res.exitCode;
}

export async function runGuardSandbox(
  args: readonly string[],
  io: SandboxIO,
  ws?: WorkspaceStore,
): Promise<number> {
  if (!ws) {
    io.err("✗ guard sandbox requires a workspace store");
    return 1;
  }
  const hermetic = args.includes("--hermetic");
  const execIdx = args.indexOf("--exec");
  if (execIdx >= 0) return handleSandboxExec(args, execIdx, hermetic, ws, io);
  const json = args.includes("--json");
  const selfArgs = hermetic ? ["--hermetic", "--self-test"] : ["--self-test"];
  const selfRun = await execSandboxBinary(ws, selfArgs);
  const kernel = selfRun.exitCode === 0 ? parseSandboxSelfTestOutput(selfRun.stdout) : null;
  const z3Bpf = await verifyBpfWithZ3(ws);
  const passed = Boolean(kernel?.passed && z3Bpf.proved);
  if (passed) await bumpV14SandboxTelemetry(ws, z3Bpf.proved);
  const report = {
    schema: "seccomp-sandbox-report-1",
    passed,
    hermetic,
    kernelSelfTest: kernel,
    z3BpfProof: z3Bpf,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `guard sandbox [${wordFor(passed, "PASS", "FAIL")}]: seccomp=${wordFor(Boolean(kernel?.seccompActive), "ACTIVE", "OFF")} bpf=${z3Bpf.verdict} (${z3Bpf.instructions} insns)`,
  );
  return passed ? 0 : 2;
}
