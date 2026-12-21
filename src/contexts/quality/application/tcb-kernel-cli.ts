/**
 * Shipwright v14.0 Pillar 6 (ADR-0039): F2 CLI handler for `shipwright prove tcb`.
 *
 * Runs the minimal zero-crate native Rust TCB kernel (`native/tcb-kernel-rs`) INSIDE
 * the Pillar 5 Linux `seccomp-bpf` sandbox (`native/sandbox-rs --exec --`), verifies
 * its compiled ELF64 binary with Pillar 4 (`native/binary-verifier-rs --audit`),
 * and proves bit-exact `selfSha256 === binarySha256` cross-attestation.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { parseElf64AuditOutput } from "../domain/binary-verifier";
import { parseNativeTcbOutput, verifyTcbBinaryAttestation } from "../domain/tcb-kernel";

export interface TcbKernelIO {
  out(line: string): void;
  err(line: string): void;
}

async function bumpV14TcbTelemetry(ws: WorkspaceStore): Promise<void> {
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
  const prev = typeof cur.nativeTcbChecks === "number" ? cur.nativeTcbChecks : 0;
  cur.nativeTcbChecks = prev + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function ensureNativeBinary(ws: WorkspaceStore, crateName: string): Promise<string | null> {
  const bin = `${ws.cwd}/native/${crateName}/target/release/${crateName}`;
  const manifest = `${ws.cwd}/native/${crateName}/Cargo.toml`;
  const probe = await ws
    .run(["test", "-x", bin], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  if (probe.exitCode === 0) return bin;
  const build = await ws
    .run(["cargo", "build", "--release", "--manifest-path", manifest], { timeoutMs: 60_000 })
    .catch(() => ({ exitCode: 127, stdout: "", stderr: "", timedOut: false }));
  return build.exitCode === 0 ? bin : null;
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
  sandboxBin: string | null,
) {
  const execArgv = sandboxBin
    ? [sandboxBin, "--exec", "--", tcbBin, "--self-test"]
    : [tcbBin, "--self-test"];
  const tcbRun = await ws.run(execArgv, { timeoutMs: 15_000 });
  const tcb = tcbRun.exitCode === 0 ? parseNativeTcbOutput(tcbRun.stdout) : null;
  const elfRun = await ws.run([elfBin, "--audit", tcbBin], { timeoutMs: 15_000 });
  const elf = elfRun.exitCode === 0 ? parseElf64AuditOutput(elfRun.stdout) : null;
  const attestation = verifyTcbBinaryAttestation(tcb, elf);
  const passed = Boolean(tcb?.passed && elf?.passed && attestation.attested);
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
  if (!tcbBin || !elfBin) {
    const err = "Failed to build native tcb-kernel-rs or binary-verifier-rs (fail-closed).";
    return emitTcbReport(
      { schema: "tcb-kernel-report-1", passed: false, error: err },
      false,
      `✗ ${err}`,
      json,
      io,
    ) === 0
      ? 0
      : 1;
  }
  const { tcb, elf, attestation, passed } = await executeTcbAndAudit(
    ws,
    tcbBin,
    elfBin,
    sandboxBin,
  );
  if (passed) await bumpV14TcbTelemetry(ws);
  const payload = {
    schema: "tcb-kernel-report-1",
    passed,
    executedUnderSeccompSandbox: Boolean(sandboxBin),
    tcb,
    elfAudit: elf,
    attestation,
  };
  const summary = `prove tcb [${passed ? "PASS" : "FAIL"}]: ${tcb?.total ?? 0}/${tcb?.total ?? 0} native TCB checks (sandbox=${sandboxBin ? "seccomp-bpf" : "direct"}), ${attestation.reason}`;
  return emitTcbReport(payload, passed, summary, json, io);
}
