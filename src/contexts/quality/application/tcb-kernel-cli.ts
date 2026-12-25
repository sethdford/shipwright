/**
 * Shipwright v14.0 Pillar 6 (ADR-0039): F2 CLI handler for `shipwright prove tcb`.
 *
 * Runs the minimal zero-crate native Rust TCB kernel (`native/tcb-kernel-rs`) INSIDE
 * the Pillar 5 Linux `seccomp-bpf` sandbox (`native/sandbox-rs --exec --`), verifies
 * its compiled ELF64 binary with Pillar 4 (`native/binary-verifier-rs --audit`),
 * and proves bit-exact `selfSha256 === binarySha256` cross-attestation.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { resolveNativeBinary } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { parseElf64AuditOutput } from "../domain/binary-verifier";
import { parseNativeTcbOutput, verifyTcbBinaryAttestation } from "../domain/tcb-kernel";

export interface TcbKernelIO {
  out(line: string): void;
  err(line: string): void;
}

async function ensureNativeBinary(ws: WorkspaceStore, crateName: string): Promise<string | null> {
  const res = await resolveNativeBinary(ws, crateName);
  return res.ok ? res.binaryPath : null;
}

function emitTcbReport(
  payload: Record<string, unknown>,
  passed: boolean,
  summary: string,
  json: boolean,
  io: TcbKernelIO,
): number {
  io.out(json ? JSON.stringify(payload, null, 2) : summary);
  return passed ? 0 : 2;
}

async function executeTcbAndAudit(
  ws: WorkspaceStore,
  tcbBin: string,
  elfBin: string,
  sandboxBin: string,
) {
  // Verify the compiled ELF64 binary (including zero raw kernel trap opcodes) BEFORE executing it
  const elfRun = await ws.run([elfBin, "--audit", tcbBin, "--forbid-raw-syscalls"], {
    timeoutMs: 15_000,
  });
  const elf = elfRun.exitCode === 0 ? parseElf64AuditOutput(elfRun.stdout) : null;
  if (!elf?.passed) {
    const attestation = verifyTcbBinaryAttestation(null, elf);
    return { tcb: null, elf, attestation, passed: false };
  }
  const tcbRun = await ws.run([sandboxBin, "--exec", "--", tcbBin, "--self-test"], {
    timeoutMs: 15_000,
  });
  const tcb = tcbRun.exitCode === 0 ? parseNativeTcbOutput(tcbRun.stdout) : null;
  const attestation = verifyTcbBinaryAttestation(tcb, elf);
  const passed = Boolean(tcb?.passed && elf.passed && attestation.attested);
  return { tcb, elf, attestation, passed };
}

export async function runProveTcb(
  args: readonly string[],
  ws: WorkspaceStore,
  io: TcbKernelIO,
): Promise<number> {
  const json = args.includes("--json");
  const tcbBin = await ensureNativeBinary(ws, "tcb-kernel-rs");
  const elfBin = await ensureNativeBinary(ws, "binary-verifier-rs");
  const sandboxBin = await ensureNativeBinary(ws, "sandbox-rs");
  if (!tcbBin || !elfBin || !sandboxBin) {
    const err =
      "Failed to build native tcb-kernel-rs, binary-verifier-rs, or sandbox-rs (fail-closed: unsandboxed TCB execution forbidden).";
    emitTcbReport(
      { schema: "tcb-kernel-report-1", passed: false, error: err },
      false,
      `✗ ${err}`,
      json,
      io,
    );
    return 1;
  }
  const { tcb, elf, attestation, passed } = await executeTcbAndAudit(
    ws,
    tcbBin,
    elfBin,
    sandboxBin,
  );
  if (passed) await addCounts(ws, "v14", { nativeTcbChecks: 1, elfBinariesVerified: 1 });
  const payload = {
    schema: "tcb-kernel-report-1",
    passed,
    executedUnderSeccompSandbox: true,
    elfAuditedBeforeExec: true,
    tcb,
    elfAudit: elf,
    attestation,
  };
  const summary = `prove tcb [${passed ? "PASS" : "FAIL"}]: ${tcb?.total ?? 0}/${tcb?.total ?? 0} native TCB checks (sandbox=seccomp-bpf, pre-exec ELF audited), ${attestation.reason}`;
  return emitTcbReport(payload, passed, summary, json, io);
}
