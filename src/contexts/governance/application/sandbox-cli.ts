/**
 * Shipwright v14.0 Pillar 5 (ADR-0039): F2 CLI handler for `shipwright guard sandbox`.
 *
 * Runs the zero-crate Rust Linux `seccomp-bpf` kernel sandbox (`native/sandbox-rs`),
 * dumps the exact cBPF bytecode, formally proves it leak-free via live Z3 `QF_BV`
 * across all 2^96 `(arch, nr, arg0)` inputs, and supports `--exec -- <cmd>` execution.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { runNative } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { runZ3, solverAnswer } from "../../../shared/kernel/solver";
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
  const first = solverAnswer(stdout);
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
  const dumpRun = await runNative(ws, "sandbox-rs", ["--dump-bpf"]);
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
  const z3 = await runZ3(ws, smt, 10_000);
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
  const res = await runNative(ws, "sandbox-rs", [...prefix, ...cmd]);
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
  const selfRun = await runNative(ws, "sandbox-rs", selfArgs);
  const kernel = selfRun.exitCode === 0 ? parseSandboxSelfTestOutput(selfRun.stdout) : null;
  const z3Bpf = await verifyBpfWithZ3(ws);
  const passed = Boolean(kernel?.passed && z3Bpf.proved);
  if (passed)
    await addCounts(ws, "v14", {
      sandboxSelfTestsPassed: 1,
      seccompBpfProved: z3Bpf.proved ? 1 : 0,
    });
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
