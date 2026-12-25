/**
 * Shipwright v18.0 Pillar 3 (ADR-0043): F2 CLI handler for `shipwright enclave`.
 *
 * Verifies RFC 6962 append-only transparency log inclusion & consistency proofs
 * (proving zero split-view history rewrites) and Hardware Attestation Quotes
 * (AMD SEV-SNP / Intel TDX / AWS Nitro / TPM 2.0) bound to WOTS-SHA256-w16 receipts.
 */

import { addCounts } from "../../../shared/kernel/counters";
import { optionValue } from "../../../shared/kernel/flags";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { wordFor } from "../../../shared/kernel/text";
import {
  createBoundEnclaveQuote,
  type EnclavePlatform,
  type EnclaveQuotePolicy,
  type HardwareAttestationQuote,
  verifyBoundEnclaveQuote,
} from "../domain/enclave-quote";
import {
  computeRfc6962Root,
  generateRfc6962ConsistencyProof,
  generateRfc6962InclusionProof,
  verifyRfc6962ConsistencyProof,
  verifyRfc6962InclusionProof,
} from "../domain/transparency-log";

export interface EnclaveCliIO {
  out(line: string): void;
  err(line: string): void;
}

function runDemoLogChecks() {
  const entries = [
    "v18:entry-0:lean4-cic-verified",
    "v18:entry-1:zk-circuit-balanced",
    "v18:entry-2:runtime-guard-clean",
    "v18:entry-3:enclave-sev-snp-attested",
  ];
  const incOk = verifyRfc6962InclusionProof(generateRfc6962InclusionProof(entries, 2));
  const consOk = verifyRfc6962ConsistencyProof(generateRfc6962ConsistencyProof(entries, 2));
  const forged = ["FORGED-ENTRY-0", ...entries.slice(1)];
  const splitViewRejected = !verifyRfc6962ConsistencyProof({
    ...generateRfc6962ConsistencyProof(forged, 2),
    oldRoot: computeRfc6962Root(entries.slice(0, 2)),
  });
  return { incOk, consOk, splitViewRejected, root: computeRfc6962Root(entries) };
}

function runDemoQuoteChecks(logRoot: string) {
  const measurement = sha256Hex("shipwright-v18-sev-snp-enclave");
  const policy: EnclaveQuotePolicy = {
    allowedPlatforms: ["amd-sev-snp", "intel-tdx", "aws-nitro", "tpm2-pcr"],
    allowedMeasurements: [measurement],
    minTcbVersion: 3,
    expectedNonce: "v18-fresh-nonce",
    expectedReceiptDigest: logRoot,
  };
  const validQuote = createBoundEnclaveQuote({
    platform: "amd-sev-snp",
    measurementSha256: measurement,
    tcbVersion: 4,
    debugDisabled: true,
    nonce: "v18-fresh-nonce",
    boundReceiptDigest: logRoot,
    seed: "sw-v18-enclave",
  });
  const quoteOk = verifyBoundEnclaveQuote(validQuote, policy).verified;
  const debugQuote = createBoundEnclaveQuote({
    platform: "amd-sev-snp",
    measurementSha256: measurement,
    tcbVersion: 4,
    debugDisabled: false,
    nonce: "v18-fresh-nonce",
    boundReceiptDigest: logRoot,
    seed: "sw-v18-enclave-dbg",
  });
  const debugEnclaveRejected = !verifyBoundEnclaveQuote(debugQuote, policy).verified;
  return { validQuote, quoteOk, debugEnclaveRejected };
}

function emitVerifyError(io: EnclaveCliIO, json: boolean, msg: string): number {
  io.out(json ? JSON.stringify({ schema: "enclave-verify-1", verified: false, error: msg }) : msg);
  return 2;
}

const VALID_PLATFORMS: readonly EnclavePlatform[] = [
  "amd-sev-snp",
  "intel-tdx",
  "aws-nitro",
  "tpm2-pcr",
];
const SHA_RE = /^(?!0{64}$)[0-9a-f]{64}$/;

/** What to expect must come from the operator: a quote cannot vouch for itself. */
function parseVerifyPolicy(
  args: readonly string[],
):
  | { readonly ok: true; readonly policy: EnclaveQuotePolicy }
  | { readonly ok: false; readonly err: string } {
  const mRaw = optionValue(args, "--expected-measurement");
  if (!mRaw) {
    return {
      ok: false,
      err: "enclave verify-quote [FAIL]: --expected-measurement <sha256> is required",
    };
  }
  const measurements = mRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (measurements.length === 0 || !measurements.every((m) => SHA_RE.test(m))) {
    return { ok: false, err: "enclave verify-quote [FAIL]: invalid --expected-measurement hex" };
  }
  const tcbRaw = optionValue(args, "--min-tcb");
  const minTcbVersion = tcbRaw !== undefined ? Number(tcbRaw) : 1;
  if (!Number.isInteger(minTcbVersion) || minTcbVersion < 1) {
    return { ok: false, err: "enclave verify-quote [FAIL]: --min-tcb must be a positive integer" };
  }
  const expectedNonce = optionValue(args, "--expected-nonce");
  const expectedReceiptDigest = optionValue(args, "--expected-receipt");
  const trustedPublicKeyHex = optionValue(args, "--trusted-pubkey");
  return {
    ok: true,
    policy: {
      allowedPlatforms: VALID_PLATFORMS,
      allowedMeasurements: measurements,
      minTcbVersion,
      ...(expectedNonce !== undefined ? { expectedNonce } : {}),
      ...(expectedReceiptDigest !== undefined ? { expectedReceiptDigest } : {}),
      ...(trustedPublicKeyHex !== undefined ? { trustedPublicKeyHex } : {}),
    },
  };
}

async function runVerifyQuoteFile(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: EnclaveCliIO,
): Promise<number> {
  const file = optionValue(args, "--file");
  if (!file)
    return emitVerifyError(
      io,
      json,
      "enclave verify-quote [FAIL]: --file <quote.json> is required",
    );
  const parsedPolicy = parseVerifyPolicy(args);
  if (!parsedPolicy.ok) return emitVerifyError(io, json, parsedPolicy.err);
  const raw = await ws.readText(file).catch(() => null);
  if (!raw) return emitVerifyError(io, json, `enclave verify-quote [FAIL]: cannot read ${file}`);
  try {
    const quote = JSON.parse(raw) as HardwareAttestationQuote;
    const integrity = verifyBoundEnclaveQuote(quote, parsedPolicy.policy);
    const digest = integrity.verified ? quote.quoteDigest : "";
    const seal = await checkReceiptSeal(ws.receiptKeys, "enclave-quote", digest, quote?.seal);
    const res = { ...withSealCheck(integrity, seal), hardwareSignatureChecked: false };
    if (res.verified) await addCounts(ws, "v18", { enclaveLogsVerified: 1 });
    io.out(
      json
        ? JSON.stringify({ schema: "enclave-verify-1", file, ...res }, null, 2)
        : `enclave verify-quote [${wordFor(res.verified, "PASS", "FAIL")}]: platform=${res.platform} ${res.reason} The hardware vendor signature is not checked.`,
    );
    return res.verified ? 0 : 2;
  } catch {
    return emitVerifyError(io, json, "enclave verify-quote [FAIL]: invalid JSON");
  }
}

async function runEnclaveDemo(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: EnclaveCliIO,
): Promise<number> {
  const { incOk, consOk, splitViewRejected, root } = runDemoLogChecks();
  const { validQuote, quoteOk, debugEnclaveRejected } = runDemoQuoteChecks(root);
  const passed = incOk && consOk && splitViewRejected && quoteOk && debugEnclaveRejected;
  const outPath = optionValue(args, "--out");
  if (passed && outPath) {
    try {
      await ws.writeText(outPath, `${JSON.stringify(validQuote, null, 2)}\n`);
    } catch {
      return emitVerifyError(io, json, `enclave demo [FAIL]: cannot write ${outPath}`);
    }
  }
  const report = {
    schema: "enclave-transparency-report-1",
    passed,
    rfc6962InclusionProved: incOk,
    rfc6962ConsistencyProved: consOk,
    splitViewHistoryRewriteRejected: splitViewRejected,
    hardwareQuoteVerified: quoteOk,
    debugEnclaveRejected,
    logMerkleRoot: root,
    measurementSha256: validQuote.measurementSha256,
    ...(outPath ? { quotePath: outPath } : {}),
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `enclave [${wordFor(passed, "PASS", "FAIL")}]: rfc6962Inc=${incOk} cons=${consOk} splitViewBlocked=${splitViewRejected} quote=${quoteOk} dbgBlocked=${debugEnclaveRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runEnclaveCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: EnclaveCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright enclave <verify-quote --file quote.json --expected-measurement sha256 [--min-tcb N] [--expected-nonce str] [--expected-receipt sha256] [--trusted-pubkey hex] | demo [--out quote.json]> [--json]",
    );
    return 0;
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub === "verify-quote" || args.includes("--file")) {
    return runVerifyQuoteFile(args, ws, json, io);
  }
  if (sub && sub !== "demo") {
    return emitVerifyError(io, json, `enclave [FAIL]: unknown subcommand '${sub}'`);
  }
  const refused = refuseWithoutInput(args, "enclave", "--file quote.json", io);
  if (refused !== null) return refused;
  return runEnclaveDemo(args, ws, json, io);
}
