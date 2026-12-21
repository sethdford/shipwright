/**
 * Shipwright v15.0 Pillar 3 (ADR-0040): F2 CLI handler for `shipwright prove attest`.
 *
 * Executes all live Lean 4 + Rust CIC bridge + Z3 QF_BV + 28-step LRAT + ELF64 +
 * hermetic Linux seccomp-bpf + native Rust TCB engines, signs a 67-chain WOTS-SHA256-w16
 * `SignedMachineProofReceipt`, verifies it offline, and supports `--verify <receipt.json>`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  type MachineAttestationClaims,
  type SignedMachineProofReceipt,
  signMachineProofReceipt,
  verifyMachineProofReceipt,
} from "../domain/machine-receipt";

export interface MachineReceiptIO {
  out(line: string): void;
  err(line: string): void;
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function parseJsonObj(raw: string): Record<string, unknown> {
  try {
    const p = JSON.parse(raw.trim()) as unknown;
    return p && typeof p === "object" && !Array.isArray(p) ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function bumpV15AttestTelemetry(ws: WorkspaceStore, receiptDigest: string): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v15-telemetry.json`;
  const raw = await ws.readText(path).catch(() => null);
  const cur = raw ? parseJsonObj(raw) : {};
  const bump = (k: string) => {
    cur[k] = (typeof cur[k] === "number" ? (cur[k] as number) : 0) + 1;
  };
  bump("machineReceiptsSigned");
  bump("cetBinariesAudited");
  bump("hermeticSandboxesVerified");
  cur.lastReceiptDigest = receiptDigest;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

async function runCliJson(
  ws: WorkspaceStore,
  subArgs: readonly string[],
  timeoutMs = 60_000,
): Promise<{ readonly ok: boolean; readonly data: Record<string, unknown> }> {
  const root = ws.packageRoot ?? ws.cwd;
  const cli = `${root}/src/cli.ts`;
  const res = await ws.run(["bun", cli, ...subArgs, "--json"], { timeoutMs });
  return { ok: res.exitCode === 0, data: parseJsonObj(res.stdout) };
}

function extractClaims(
  commitSha: string,
  lean: Record<string, unknown>,
  bridge: Record<string, unknown>,
  bitvec: Record<string, unknown>,
  sandbox: Record<string, unknown>,
  tcb: Record<string, unknown>,
): MachineAttestationClaims {
  const leanAudit = (lean.audit ?? {}) as Record<string, unknown>;
  const lrat = (bitvec.bitBlastLrat ?? {}) as Record<string, unknown>;
  const kSelf = (sandbox.kernelSelfTest ?? {}) as Record<string, unknown>;
  const z3Bpf = (sandbox.z3BpfProof ?? {}) as Record<string, unknown>;
  const elf = (tcb.elfAudit ?? {}) as Record<string, unknown>;
  const tcbObj = (tcb.tcb ?? {}) as Record<string, unknown>;
  return {
    commitSha,
    leanTheoremsAudited: Number(leanAudit.theoremsAudited ?? 0),
    lean4CicExportSha256: String(bridge.exportSha256 ?? ""),
    lean4CicTheoremsRechecked: Number(bridge.theoremsVerified ?? 0),
    tcbBinarySha256: String(tcbObj.selfSha256 ?? ""),
    tcbElfMerkleRoot: String(elf.sectionMerkleRoot ?? ""),
    seccompBpfInstructions: Number(z3Bpf.instructions ?? 0),
    seccompBpfProvedUnsat: z3Bpf.proved === true,
    rlimitsEnforced: kSelf.rlimitsEnforced === true,
    bitBlastLratSteps: Number(lrat.stepsChecked ?? 0),
  };
}

async function collectLiveClaims(
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly claims: MachineAttestationClaims }
  | { readonly ok: false; readonly err: string }
> {
  const head = await ws
    .run(["git", "rev-parse", "--short", "HEAD"], { timeoutMs: 5_000 })
    .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  const commitSha = head.exitCode === 0 && head.stdout.trim() ? head.stdout.trim() : "HEAD";
  const lean = await runCliJson(ws, ["prove", "lean"]);
  const bridge = await runCliJson(ws, ["prove", "dual-kernel", "--lean4-bridge"]);
  const bitvec = await runCliJson(ws, ["prove", "bitvec"]);
  const sandbox = await runCliJson(ws, ["guard", "sandbox", "--hermetic"]);
  const tcb = await runCliJson(ws, ["prove", "tcb"]);
  if (!lean.ok || !bridge.ok || !bitvec.ok || !sandbox.ok || !tcb.ok) {
    return {
      ok: false,
      err: `Live v15 engines failed (lean=${lean.ok}, bridge=${bridge.ok}, bitvec=${bitvec.ok}, sandbox=${sandbox.ok}, tcb=${tcb.ok}).`,
    };
  }
  return {
    ok: true,
    claims: extractClaims(commitSha, lean.data, bridge.data, bitvec.data, sandbox.data, tcb.data),
  };
}

async function handleVerifyReceipt(
  filePath: string,
  json: boolean,
  ws: WorkspaceStore,
  io: MachineReceiptIO,
): Promise<number> {
  const raw = await ws.readText(filePath);
  if (raw === null) {
    io.err(`✗ Cannot read machine receipt: ${filePath}`);
    return 1;
  }
  let receipt: SignedMachineProofReceipt;
  try {
    receipt = JSON.parse(raw) as SignedMachineProofReceipt;
  } catch {
    io.err(`✗ Invalid JSON in machine receipt: ${filePath}`);
    return 2;
  }
  const result = verifyMachineProofReceipt(receipt);
  io.out(
    json
      ? JSON.stringify(result, null, 2)
      : `prove attest --verify [${result.verified ? "PASS" : "FAIL"}]: ${result.reason}`,
  );
  return result.verified ? 0 : 2;
}

export async function runProveAttest(
  args: readonly string[],
  ws: WorkspaceStore,
  io: MachineReceiptIO,
): Promise<number> {
  const json = args.includes("--json");
  const verifyPath = flagVal(args, "--verify");
  if (verifyPath) return handleVerifyReceipt(verifyPath, json, ws, io);

  const collected = await collectLiveClaims(ws);
  if (!collected.ok) {
    const fail = { schema: "machine-attest-report-1", passed: false, error: collected.err };
    io.out(json ? JSON.stringify(fail, null, 2) : `prove attest [FAIL]: ${collected.err}`);
    return 2;
  }
  const seed = `${collected.claims.commitSha}:${collected.claims.tcbBinarySha256}:${Date.now()}`;
  const receipt = signMachineProofReceipt(collected.claims, seed);
  const verification = verifyMachineProofReceipt(receipt);
  const outPath =
    flagVal(args, "--out") ?? (ws.home ? `${ws.home}/.shipwright/v15-machine-receipt.json` : null);
  if (outPath && verification.verified) {
    await ws.writeText(outPath, `${JSON.stringify(receipt, null, 2)}\n`).catch(() => {});
  }
  if (verification.verified) await bumpV15AttestTelemetry(ws, receipt.canonicalDigest);
  const report = {
    schema: "machine-attest-report-1",
    passed: verification.verified,
    receiptPath: outPath,
    verification,
    receipt,
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `prove attest [${verification.verified ? "PASS" : "FAIL"}]: ${verification.reason}`,
  );
  return verification.verified ? 0 : 2;
}
