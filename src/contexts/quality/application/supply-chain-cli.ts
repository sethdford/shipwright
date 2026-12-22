/**
 * Shipwright v16.0 Pack 4 (ADR-0041): F2 CLI handler for `shipwright supply-chain`.
 *
 * Builds an SBOM from the lockfile, runs real `binary-verifier-rs --audit`
 * (ELF64 PIE/RELRO/NX/W^X + Merkle root) and live `sandbox-rs --hermetic --self-test`
 * (Linux seccomp-bpf + RLIMIT_CORE=0), and seals the release receipt with
 * this machine's receipt key (ADR-0044). CVEs are checked only against an --advisories file.
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { wordFor } from "../../../shared/kernel/text";
import { parseElf64AuditOutput } from "../domain/binary-verifier";
import { matchLockfileAdvisories, parseLockfileToCycloneDx } from "../domain/lockfile-sbom";
import { machineSha256Hex } from "../domain/machine-receipt";
import {
  type AdvisoryEntry,
  auditSbomAndLockfile,
  computeSupplyChainClaimsDigest,
  type SignedSupplyChainReceipt,
  type SupplyChainReleaseClaims,
  signSupplyChainReceipt,
  verifySupplyChainReceipt,
} from "../domain/supply-chain-release";
import { resolveNativeCrateBinary } from "./native-crate";

export interface SupplyChainCliIO {
  out(line: string): void;
  err(line: string): void;
}

async function bumpV16SupplyChainTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v16-telemetry.json`;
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
  cur.supplyChainReleasesProved =
    (typeof cur.supplyChainReleasesProved === "number" ? cur.supplyChainReleasesProved : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

interface AttestOptions {
  readonly lockfile?: string;
  readonly release?: string;
  readonly advisories?: string;
  /** The demo describes Shipwright itself; everything else describes the current directory. */
  readonly demo: boolean;
}

async function packageVersionTag(ws: WorkspaceStore, root: string): Promise<string> {
  const raw = await ws.readText(`${root}/package.json`).catch(() => null);
  try {
    const version = (JSON.parse(raw ?? "") as { version?: unknown }).version;
    if (typeof version === "string") return `v${version}`;
  } catch {
    // no readable package.json: the release has no tag to claim
  }
  return "unreleased";
}

async function loadProjectSbom(ws: WorkspaceStore, opts: AttestOptions) {
  const root = opts.demo ? (ws.packageRoot ?? ws.cwd) : ws.cwd;
  const lockfile = opts.lockfile ?? `${root}/bun.lock`;
  const raw = (await ws.readText(lockfile).catch(() => null)) ?? "";
  const parsed = parseLockfileToCycloneDx(lockfile, raw);
  const releaseTag =
    opts.release ?? (opts.lockfile ? "unreleased" : await packageVersionTag(ws, root));
  return { ...parsed, releaseTag, lockfileSha256: raw ? machineSha256Hex(raw) : "" };
}

/** `null` when no advisory list was given: the receipt then says the CVE scan was not run. */
async function loadAdvisories(
  ws: WorkspaceStore,
  path: string | undefined,
): Promise<readonly AdvisoryEntry[] | null> {
  if (!path) return null;
  const parsed: unknown = JSON.parse((await ws.readText(path)) ?? "null");
  if (!Array.isArray(parsed)) throw new Error(`Advisory file is not a JSON array: ${path}`);
  return parsed as readonly AdvisoryEntry[];
}

async function runLiveSupplyChainProbes(ws: WorkspaceStore, opts: AttestOptions) {
  const sbomInput = await loadProjectSbom(ws, opts);
  const advisories = await loadAdvisories(ws, opts.advisories);
  const sbomAudit = auditSbomAndLockfile(
    sbomInput.packages,
    sbomInput.lockfileDigests,
    matchLockfileAdvisories(sbomInput.packages, advisories ?? []),
  );
  const binRes = await resolveNativeCrateBinary(ws, "binary-verifier-rs");
  const auditRun = binRes.ok
    ? await ws
        .run([binRes.binaryPath, "--audit", binRes.binaryPath], { timeoutMs: 15_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "exec failed", timedOut: false }))
    : { exitCode: 127, stdout: "", stderr: binRes.error, timedOut: false };
  const elfVerdict = parseElf64AuditOutput(auditRun.stdout);
  const sbRes = await resolveNativeCrateBinary(ws, "sandbox-rs");
  const sbRun = sbRes.ok
    ? await ws
        .run([sbRes.binaryPath, "--hermetic", "--self-test"], { timeoutMs: 15_000 })
        .catch(() => ({ exitCode: 127, stdout: "", stderr: "exec failed", timedOut: false }))
    : { exitCode: 127, stdout: "", stderr: sbRes.error, timedOut: false };
  let hermeticSandboxProved = false;
  if (sbRun.exitCode === 0) {
    try {
      const p = JSON.parse(sbRun.stdout.trim()) as Record<string, unknown>;
      hermeticSandboxProved =
        p.PASS === true && p.rlimitsEnforced === true && p.seccompActive === true;
    } catch {
      hermeticSandboxProved = false;
    }
  }
  return {
    sbomInput,
    sbomAudit,
    cveScanRun: advisories !== null,
    elfVerdict,
    hermeticSandboxProved,
  };
}

const sealDigest = (r: SignedSupplyChainReceipt): string =>
  machineSha256Hex(`${computeSupplyChainClaimsDigest(r.claims)}|${r.issuedAt}`);

async function checkReceipt(receipt: SignedSupplyChainReceipt, ws: WorkspaceStore) {
  const integrity = verifySupplyChainReceipt(receipt);
  const digest = integrity.verified ? sealDigest(receipt) : "";
  const seal = await checkReceiptSeal(ws.receiptKeys, "supply-chain", digest, receipt?.seal);
  return withSealCheck(integrity, seal);
}

async function signAndSeal(
  claims: SupplyChainReleaseClaims,
  ws: WorkspaceStore,
): Promise<SignedSupplyChainReceipt> {
  const unsealed = signSupplyChainReceipt(claims, ws.receiptKeys?.randomHex(32) ?? "unsealed");
  const seal = await ws.receiptKeys?.seal("supply-chain", sealDigest(unsealed));
  return seal ? { ...unsealed, seal } : unsealed;
}

async function evaluateSupplyChainRelease(ws: WorkspaceStore, opts: AttestOptions) {
  const { sbomInput, sbomAudit, cveScanRun, elfVerdict, hermeticSandboxProved } =
    await runLiveSupplyChainProbes(ws, opts);
  const claims = {
    releaseTag: sbomInput.releaseTag,
    sbomSha256: sbomAudit.sbomSha256,
    lockfileSha256: sbomInput.lockfileSha256,
    packageCount: sbomAudit.packageCount,
    reachableCriticalOrHighCves: cveScanRun ? sbomAudit.reachableCriticalOrHighCves : null,
    elfBinarySha256: elfVerdict?.binarySha256 ?? "",
    elfMerkleRoot: elfVerdict?.sectionMerkleRoot ?? "",
    elfHardened: Boolean(elfVerdict?.passed),
    hermeticSandboxProved,
  };
  const signed = await signAndSeal(claims, ws);
  const verified = await checkReceipt(signed, ws);
  const tampered = { ...signed, claims: { ...claims, reachableCriticalOrHighCves: 1 } };
  const tamperRejected = !verifySupplyChainReceipt(tampered).verified;
  const passed = sbomAudit.safe && verified.verified && tamperRejected;
  return {
    passed,
    signed,
    cycloneDx: sbomInput.cycloneDx,
    report: {
      schema: "supply-chain-report-1",
      passed,
      releaseTag: claims.releaseTag,
      packageCount: claims.packageCount,
      sbomSafe: sbomAudit.safe,
      sbomViolations: sbomAudit.violations.slice(0, 5),
      cveScan: cveScanRun ? "run" : "not run",
      elfHardened: claims.elfHardened,
      hermeticSandboxProved,
      wotsReceiptVerified: verified.verified,
      tamperRejected,
      canonicalDigest: signed.canonicalDigest,
    },
  };
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitSupplyVerifyFail(io: SupplyChainCliIO, json: boolean, reason: string): number {
  io.out(
    json
      ? JSON.stringify({ schema: "supply-chain-verify-1", verified: false, reason })
      : `supply-chain verify [FAIL]: ${reason}`,
  );
  return 2;
}

async function verifySupplyReceiptFile(
  receiptPath: string,
  ws: WorkspaceStore,
  json: boolean,
  io: SupplyChainCliIO,
): Promise<number> {
  const raw = await ws.readText(receiptPath).catch(() => null);
  if (!raw) return emitSupplyVerifyFail(io, json, `cannot read ${receiptPath}`);
  try {
    const parsed = JSON.parse(raw) as Parameters<typeof verifySupplyChainReceipt>[0];
    const res = await checkReceipt(parsed, ws);
    const out = { schema: "supply-chain-verify-1", receiptPath, ...res };
    io.out(
      json
        ? JSON.stringify(out, null, 2)
        : `supply-chain verify [${wordFor(res.verified, "PASS", "FAIL")}]: ${res.reason}`,
    );
    return res.verified ? 0 : 2;
  } catch {
    return emitSupplyVerifyFail(io, json, "Invalid JSON");
  }
}

export async function runSupplyChainCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SupplyChainCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright supply-chain <verify --receipt file.json | attest [--lockfile path] [--release tag] [--advisories osv.json] [--sbom-out bom.json] [--out file.json] | demo> [--json]",
    );
    return 0;
  }
  const receiptFile = flagVal(args, "--receipt");
  if (receiptFile) return verifySupplyReceiptFile(receiptFile, ws, json, io);
  if (args[0] === "verify") {
    const refused = refuseWithoutInput(args, "supply-chain", "--receipt file.json", io);
    if (refused !== null) return refused;
  }
  return attestSupplyChain(args, ws, io);
}

async function attestSupplyChain(
  args: readonly string[],
  ws: WorkspaceStore,
  io: SupplyChainCliIO,
): Promise<number> {
  const json = args.includes("--json");
  const { passed, signed, cycloneDx, report } = await evaluateSupplyChainRelease(ws, {
    lockfile: flagVal(args, "--lockfile"),
    release: flagVal(args, "--release"),
    advisories: flagVal(args, "--advisories"),
    demo: args[0] === "demo",
  });
  const sbomOut = flagVal(args, "--sbom-out");
  if (passed && sbomOut) {
    await ws.writeText(sbomOut, `${JSON.stringify(cycloneDx, null, 2)}\n`).catch(() => {});
  }
  const outPath =
    flagVal(args, "--out") ??
    (ws.home ? `${ws.home}/.shipwright/v16-supply-chain-receipt.json` : undefined);
  if (passed && outPath) {
    await ws.writeText(outPath, `${JSON.stringify(signed, null, 2)}\n`).catch(() => {});
  }
  if (passed) await bumpV16SupplyChainTelemetry(ws);
  const payload = { ...report, ...(outPath ? { receiptPath: outPath } : {}) };
  io.out(
    json
      ? JSON.stringify(payload, null, 2)
      : `supply-chain [${wordFor(passed, "PASS", "FAIL")}]: pkgs=${report.packageCount} elf=${report.elfHardened} hermetic=${report.hermeticSandboxProved} cveScan=${report.cveScan} sealed=${report.wotsReceiptVerified} tamperRejected=${report.tamperRejected}`,
  );
  return passed ? 0 : 2;
}
