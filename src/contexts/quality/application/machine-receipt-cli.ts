/**
 * Shipwright v15.0 Pillar 3 (ADR-0040): F2 CLI handler for `shipwright prove attest`.
 *
 * Executes all live Lean 4 + Rust CIC bridge + Z3 QF_BV + 28-step LRAT + ELF64 +
 * hermetic Linux seccomp-bpf + native Rust TCB engines and seals the result with this machine's
 * receipt key. `--verify <receipt.json>` accepts only receipts sealed by a trusted key (ADR-0044).
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { wordFor } from "../../../shared/kernel/text";
import {
  computeMachineClaimsDigest,
  type MachineAttestationClaims,
  machineSha256Hex,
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

/** The engines run from the Shipwright checkout, so that is the commit the receipt is about. */
async function toolchainCommit(ws: WorkspaceStore): Promise<string | null> {
  const git = (args: readonly string[]) =>
    ws
      .run(["git", ...args], { cwd: ws.packageRoot ?? ws.cwd, timeoutMs: 5_000 })
      .catch(() => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false }));
  const head = await git(["rev-parse", "HEAD"]);
  const status = await git(["status", "--porcelain"]);
  const sha = head.stdout.trim();
  if (head.exitCode !== 0 || !sha || status.exitCode !== 0) return null;
  return status.stdout.trim() ? `${sha}-dirty` : sha;
}

/** `issuedAt` is outside the claims digest, so the seal covers it too. */
const sealDigest = (r: SignedMachineProofReceipt): string =>
  machineSha256Hex(`${computeMachineClaimsDigest(r.claims)}|${r.issuedAt}`);

async function checkReceipt(receipt: SignedMachineProofReceipt, ws: WorkspaceStore) {
  const integrity = verifyMachineProofReceipt(receipt);
  const digest = integrity.verified ? sealDigest(receipt) : "";
  const seal = await checkReceiptSeal(ws.receiptKeys, "machine-proof", digest, receipt?.seal);
  return withSealCheck(integrity, seal);
}

async function sealReceipt(
  unsealed: SignedMachineProofReceipt,
  ws: WorkspaceStore,
): Promise<SignedMachineProofReceipt> {
  if (!ws.receiptKeys) return unsealed;
  return { ...unsealed, seal: await ws.receiptKeys.seal("machine-proof", sealDigest(unsealed)) };
}

async function collectLiveClaims(
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly claims: MachineAttestationClaims }
  | { readonly ok: false; readonly err: string }
> {
  const commitSha = await toolchainCommit(ws);
  if (!commitSha) {
    return { ok: false, err: "Cannot attest: the Shipwright install is not a git checkout." };
  }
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
  expectedCommit: string | undefined,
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
  const checked = await checkReceipt(receipt, ws);
  const wrongCommit =
    expectedCommit !== undefined && receipt?.claims?.commitSha !== expectedCommit
      ? `Receipt is for commit ${String(receipt?.claims?.commitSha)}, not ${expectedCommit}.`
      : null;
  const result = wrongCommit
    ? {
        ...checked,
        verified: false,
        violations: [...checked.violations, wrongCommit],
        reason: wrongCommit,
      }
    : checked;
  io.out(
    json
      ? JSON.stringify(result, null, 2)
      : `prove attest --verify [${wordFor(result.verified, "PASS", "FAIL")}]: ${result.reason}`,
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
  if (verifyPath) return handleVerifyReceipt(verifyPath, flagVal(args, "--commit"), json, ws, io);

  const collected = await collectLiveClaims(ws);
  if (!collected.ok) {
    const fail = { schema: "machine-attest-report-1", passed: false, error: collected.err };
    io.out(json ? JSON.stringify(fail, null, 2) : `prove attest [FAIL]: ${collected.err}`);
    return 2;
  }
  const seed = ws.receiptKeys?.randomHex(32) ?? "unsealed";
  const receipt = await sealReceipt(signMachineProofReceipt(collected.claims, seed), ws);
  const verification = await checkReceipt(receipt, ws);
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
      : `prove attest [${wordFor(verification.verified, "PASS", "FAIL")}]: ${verification.reason}`,
  );
  return verification.verified ? 0 : 2;
}
