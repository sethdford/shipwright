/**
 * Shipwright v14.0 Pillar 4 (ADR-0039): F2 CLI handler for `shipwright prove binary`.
 *
 * Runs the zero-crate Rust ELF64 & x86-64 machine-code verifier (`native/binary-verifier-rs`)
 * to verify PIE, Full RELRO, NX stack, W^X, zero RPATH/RUNPATH, forbidden dynamic imports,
 * raw x86-64 syscall opcode scans, and deterministic section-level ELF SHA-256 Merkle roots.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type Elf64AuditVerdict,
  parseBinarySelfTestOutput,
  parseElf64AuditOutput,
} from "../domain/binary-verifier";

export interface BinaryVerifierIO {
  out(line: string): void;
  err(line: string): void;
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

async function bumpV14BinaryTelemetry(ws: WorkspaceStore, verifiedDelta: number): Promise<void> {
  if (!ws.home || verifiedDelta <= 0) return;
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
  const prev = typeof cur.elfBinariesVerified === "number" ? cur.elfBinariesVerified : 0;
  cur.elfBinariesVerified = prev + verifiedDelta;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function execBinaryVerifier(
  ws: WorkspaceStore,
  cliArgs: readonly string[],
): Promise<{
  readonly binaryPath: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const binaryPath = `${ws.cwd}/native/binary-verifier-rs/target/release/binary-verifier-rs`;
  const manifestPath = `${ws.cwd}/native/binary-verifier-rs/Cargo.toml`;
  let run = await ws
    .run([binaryPath, ...cliArgs], { timeoutMs: 15_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "not built", timedOut: false }));
  if (run.exitCode === 127) {
    const build = await ws
      .run(["cargo", "build", "--release", "--manifest-path", manifestPath], { timeoutMs: 60_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "cargo unavailable", timedOut: false }));
    if (build.exitCode !== 0) {
      return {
        binaryPath,
        exitCode: 127,
        stdout: "",
        stderr: build.stderr.trim() || "cargo build failed",
      };
    }
    run = await ws
      .run([binaryPath, ...cliArgs], { timeoutMs: 15_000 })
      .catch(() => ({ exitCode: 127, stdout: "", stderr: "exec failed", timedOut: false }));
  }
  return { binaryPath, exitCode: run.exitCode, stdout: run.stdout, stderr: run.stderr };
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
  const res = await execBinaryVerifier(ws, cliArgs);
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
  const fileArg = flagVal(args, "--file");
  if (fileArg) {
    const res = await auditTargetFile(fileArg, forbidSys, requireCet, ws);
    const passed = Boolean(res.audit?.passed);
    if (passed) await bumpV14BinaryTelemetry(ws, 1);
    io.out(
      json
        ? JSON.stringify(res, null, 2)
        : `prove binary [${passed ? "PASS" : "FAIL"}]: ${fileArg} (merkle=${res.audit?.sectionMerkleRoot.slice(0, 12) ?? "none"})`,
    );
    return passed ? 0 : 2;
  }

  const selfRun = await execBinaryVerifier(ws, ["--self-test"]);
  const selfTest = selfRun.exitCode === 0 ? parseBinarySelfTestOutput(selfRun.stdout) : null;
  const selfBinaryAudit = await auditTargetFile(selfRun.binaryPath, false, false, ws);
  const passed = Boolean(selfTest?.passed && selfBinaryAudit.audit?.passed);
  if (passed) await bumpV14BinaryTelemetry(ws, 1);
  const report = {
    schema: "binary-verify-report-1",
    passed,
    selfTest,
    selfBinaryAudit,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `prove binary [${passed ? "PASS" : "FAIL"}]: selfTest=${selfTest?.total ?? 0}/${selfTest?.total ?? 0}, selfElf=${selfBinaryAudit.audit?.arch ?? "none"} merkle=${selfBinaryAudit.audit?.sectionMerkleRoot.slice(0, 12) ?? "none"}`,
  );
  return passed ? 0 : 2;
}
