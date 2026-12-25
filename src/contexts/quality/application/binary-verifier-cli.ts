/**
 * Shipwright v14.0 Pillar 4 (ADR-0039): F2 CLI handler for `shipwright prove binary`.
 *
 * Runs the zero-crate Rust ELF64 & x86-64 machine-code verifier (`native/binary-verifier-rs`)
 * to verify PIE, Full RELRO, NX stack, W^X, zero RPATH/RUNPATH, forbidden dynamic imports,
 * raw x86-64 syscall opcode scans, and deterministic section-level ELF SHA-256 Merkle roots.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import { runNative } from "../../../shared/kernel/native-binary";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { wordFor } from "../../../shared/kernel/text";
import {
  type Elf64AuditVerdict,
  parseBinarySelfTestOutput,
  parseElf64AuditOutput,
} from "../domain/binary-verifier";

export interface BinaryVerifierIO {
  out(line: string): void;
  err(line: string): void;
}

async function auditTargetFile(
  filePath: string,
  forbidRawSyscalls: boolean,
  requireCet: boolean,
  ws: WorkspaceStore,
): Promise<{
  readonly target: string;
  readonly audit: Elf64AuditVerdict | null;
  readonly error?: string;
}> {
  const cliArgs = [
    "--audit",
    filePath,
    ...(forbidRawSyscalls ? ["--forbid-raw-syscalls"] : []),
    ...(requireCet ? ["--require-cet"] : []),
  ];
  const res = await runNative(ws, "binary-verifier-rs", cliArgs);
  const parsed = parseElf64AuditOutput(res.stdout);
  const audit = parsed && (res.exitCode === 0 || !parsed.passed) ? parsed : null;
  return {
    target: filePath,
    audit,
    ...(audit
      ? {}
      : {
          error:
            res.stderr.trim() ||
            `binary-verifier-rs exited with code ${res.exitCode} without valid verdict`,
        }),
  };
}

export async function runProveBinary(
  args: readonly string[],
  ws: WorkspaceStore,
  io: BinaryVerifierIO,
): Promise<number> {
  const json = args.includes("--json");
  const forbidSys = args.includes("--forbid-raw-syscalls");
  const requireCet = args.includes("--require-cet");
  const fileArg = optionValue(args, "--file");
  if (fileArg) {
    const res = await auditTargetFile(fileArg, forbidSys, requireCet, ws);
    const passed = Boolean(res.audit?.passed);
    if (passed) await addCounts(ws, "v14", { elfBinariesVerified: 1 });
    io.out(
      json
        ? JSON.stringify(res, null, 2)
        : `prove binary [${wordFor(passed, "PASS", "FAIL")}]: ${fileArg} (merkle=${res.audit?.sectionMerkleRoot.slice(0, 12) ?? "none"})`,
    );
    return passed ? 0 : 2;
  }

  const selfRun = await runNative(ws, "binary-verifier-rs", ["--self-test"]);
  const selfTest = selfRun.exitCode === 0 ? parseBinarySelfTestOutput(selfRun.stdout) : null;
  const selfBinaryAudit = await auditTargetFile(selfRun.binaryPath, false, false, ws);
  const passed = Boolean(selfTest?.passed && selfBinaryAudit.audit?.passed);
  if (passed) await addCounts(ws, "v14", { elfBinariesVerified: 1 });
  const report = {
    schema: "binary-verify-report-1",
    passed,
    selfTest,
    selfBinaryAudit,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `prove binary [${wordFor(passed, "PASS", "FAIL")}]: selfTest=${selfTest?.total ?? 0}/${selfTest?.total ?? 0}, selfElf=${selfBinaryAudit.audit?.arch ?? "none"} merkle=${selfBinaryAudit.audit?.sectionMerkleRoot.slice(0, 12) ?? "none"}`,
  );
  return passed ? 0 : 2;
}
