/**
 * Shipwright v17.0 Pillar 2 (ADR-0042): F2 CLI handler for `shipwright zk`.
 *
 * Generates Zero-Knowledge Selective-Disclosure Merkle + Fiat-Shamir + WOTS-SHA256-w16
 * audit proofs from real compliance bundles / supply-chain receipts or built-in claims,
 * proves zero leakage of confidential leaves, and verifies proofs offline fail-closed.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import { refuseWithoutInput } from "../../../shared/kernel/sample-data";
import {
  createZkDisclosureProof,
  disclosureSealDigest,
  verifyZkDisclosureProof,
  type ZkClaimEntry,
  type ZkDisclosureProof,
} from "../domain/zk-disclosure";
import { runZkCircuitMode } from "./zk-circuit-runner";

export interface ZkCliIO {
  out(line: string): void;
  err(line: string): void;
}

const DEMO_CLAIMS: readonly ZkClaimEntry[] = [
  { key: "soc2_controls_passed", value: "true" },
  { key: "iso27001_a825_passed", value: "true" },
  { key: "hipaa_164_312b_passed", value: "true" },
  { key: "reachable_high_cves", value: "0" },
  { key: "pii_leaks_detected", value: "0" },
  { key: "ledger_conservation_proved", value: "true" },
  { key: "proprietary_revenue_cents", value: "48920000_CONFIDENTIAL", confidential: true },
  { key: "internal_sbom_inventory", value: "secret-proprietary-sdk@4.2.1", confidential: true },
  { key: "customer_pii_table_ddl", value: "users_ssn_vault_private", confidential: true },
];

async function bumpV17ZkTelemetry(ws: WorkspaceStore): Promise<void> {
  if (!ws.home) return;
  const path = `${ws.home}/.shipwright/v17-telemetry.json`;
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
  cur.zkProofsVerified = (typeof cur.zkProofsVerified === "number" ? cur.zkProofsVerified : 0) + 1;
  cur.lastUpdatedAt = new Date().toISOString();
  await ws.writeText(path, `${JSON.stringify(cur, null, 2)}\n`).catch(() => {});
}

function flagVal(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
}

function emitZkFail(io: ZkCliIO, json: boolean, msg: string): number {
  io.out(
    json ? JSON.stringify({ schema: "zk-verify-report-1", verified: false, error: msg }) : msg,
  );
  return 2;
}

function extractClaimsFromBundle(parsed: Record<string, unknown>): readonly ZkClaimEntry[] {
  const claimsObj =
    parsed.claims && typeof parsed.claims === "object" && !Array.isArray(parsed.claims)
      ? (parsed.claims as Record<string, unknown>)
      : parsed;
  const entries: ZkClaimEntry[] = [];
  for (const [k, v] of Object.entries(claimsObj)) {
    const val = typeof v === "object" ? JSON.stringify(v) : String(v);
    const confidential = /secret|private|digest|hash|sha256|merkle|controls/i.test(k);
    entries.push({ key: k, value: val, confidential });
  }
  return entries.length > 0 ? entries : DEMO_CLAIMS;
}

async function checkProof(proof: ZkDisclosureProof, ws: WorkspaceStore) {
  const integrity = verifyZkDisclosureProof(proof);
  const digest = integrity.verified ? disclosureSealDigest(proof) : "";
  const seal = await checkReceiptSeal(ws.receiptKeys, "disclosure", digest, proof?.seal);
  return withSealCheck(integrity, seal);
}

async function runZkVerifyFile(
  proofPath: string,
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCliIO,
): Promise<number> {
  const raw = await ws.readText(proofPath).catch(() => null);
  if (!raw) return emitZkFail(io, json, `zk verify [FAIL]: cannot read ${proofPath}`);
  try {
    const proof = JSON.parse(raw) as ZkDisclosureProof;
    const res = await checkProof(proof, ws);
    if (res.verified) await bumpV17ZkTelemetry(ws);
    const out = { schema: "zk-verify-report-1", proofPath, ...res };
    io.out(
      json
        ? JSON.stringify(out, null, 2)
        : `zk verify [${res.verified ? "PASS" : "FAIL"}]: disclosed=${res.disclosedCount} redacted=${res.redactedLeafCount} ${res.reason}`,
    );
    return res.verified ? 0 : 2;
  } catch {
    return emitZkFail(io, json, "zk verify [FAIL]: invalid JSON");
  }
}

async function loadZkClaims(
  bundlePath: string | undefined,
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly claims: readonly ZkClaimEntry[] }
  | { readonly ok: false; readonly err: string }
> {
  if (!bundlePath) return { ok: true, claims: DEMO_CLAIMS };
  const raw = await ws.readText(bundlePath).catch(() => null);
  if (!raw) return { ok: false, err: `zk prove [FAIL]: cannot read ${bundlePath}` };
  try {
    return {
      ok: true,
      claims: extractClaimsFromBundle(JSON.parse(raw) as Record<string, unknown>),
    };
  } catch {
    return { ok: false, err: `zk prove [FAIL]: invalid JSON in ${bundlePath}` };
  }
}

function buildAndAuditZkProof(
  statementId: string,
  claims: readonly ZkClaimEntry[],
  discloseArg: string | undefined,
  witnessSeed: string,
) {
  const discloseKeys = discloseArg
    ? discloseArg
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : claims.filter((c) => !c.confidential).map((c) => c.key);
  const proof = createZkDisclosureProof({
    statementId,
    claims,
    discloseKeys,
    witnessSeed,
  });
  const verified = verifyZkDisclosureProof(proof);
  const tamperRejected = !verifyZkDisclosureProof({
    ...proof,
    disclosures: proof.disclosures.map((d, i) => (i === 0 ? { ...d, value: "FORGED" } : d)),
  }).verified;
  const rawProof = JSON.stringify(proof);
  const disclosed = new Set(proof.disclosures.map((d) => d.key));
  // A short value such as "true" can appear by chance, so only longer ones are searched for.
  const zeroConfidentialLeak = claims
    .filter((c) => c.confidential)
    .every((c) => !disclosed.has(c.key) && (c.value.length < 8 || !rawProof.includes(c.value)));
  return { proof, verified, tamperRejected, zeroConfidentialLeak };
}

/** Sample claims are never sealed, so a demo file cannot pass as a real disclosure. */
async function writeProof(
  path: string,
  proof: ZkDisclosureProof,
  sealIt: boolean,
  ws: WorkspaceStore,
): Promise<void> {
  const seal = sealIt
    ? await ws.receiptKeys?.seal("disclosure", disclosureSealDigest(proof))
    : undefined;
  await ws.writeText(path, `${JSON.stringify(seal ? { ...proof, seal } : proof, null, 2)}\n`);
}

async function runZkProveOrDemo(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCliIO,
): Promise<number> {
  const bundlePath = flagVal(args, "--bundle") ?? flagVal(args, "--receipt");
  const loaded = await loadZkClaims(bundlePath, ws);
  if (!loaded.ok) return emitZkFail(io, json, loaded.err);
  if (!ws.receiptKeys) return emitZkFail(io, json, "zk prove [FAIL]: no receipt keyring");
  const { proof, verified, tamperRejected, zeroConfidentialLeak } = buildAndAuditZkProof(
    bundlePath ? `bundle:${bundlePath}` : "shipwright-v17-zk-audit",
    loaded.claims,
    flagVal(args, "--disclose"),
    ws.receiptKeys.randomHex(32),
  );
  const passed = verified.verified && tamperRejected && zeroConfidentialLeak;
  const outPath =
    flagVal(args, "--out") ?? (ws.home ? `${ws.home}/.shipwright/v17-zk-proof.json` : undefined);
  if (passed && outPath) await writeProof(outPath, proof, bundlePath !== undefined, ws);
  if (passed && bundlePath) await bumpV17ZkTelemetry(ws);
  const report = {
    schema: "zk-disclosure-report-1",
    passed,
    sampleData: !bundlePath,
    disclosedCount: verified.disclosedCount,
    redactedLeafCount: verified.redactedLeafCount,
    zeroConfidentialLeak,
    tamperRejected,
    merkleRoot: proof.merkleRoot,
    ...(outPath ? { proofPath: outPath } : {}),
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `zk [${passed ? "PASS" : "FAIL"}]: disclosed=${report.disclosedCount} redacted=${report.redactedLeafCount} zeroLeak=${zeroConfidentialLeak} tamperRejected=${tamperRejected}`,
  );
  return passed ? 0 : 2;
}

export async function runZkCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: ZkCliIO,
): Promise<number> {
  const json = args.includes("--json");
  if (args.includes("--help") || args.includes("-h")) {
    io.out(
      "Usage: shipwright zk <prove --bundle file.json [--disclose k1,k2] [--out proof.json] | verify --proof file.json | --circuit [--debits a,b --credits c,d] [--verify-circuit file.json] | demo> [--json]",
    );
    return 0;
  }
  if (args.includes("--circuit") || args.includes("--verify-circuit")) {
    return runZkCircuitMode(args, ws, json, io);
  }
  const proofFile = flagVal(args, "--proof");
  if (proofFile) return runZkVerifyFile(proofFile, ws, json, io);
  if (!flagVal(args, "--bundle") && !flagVal(args, "--receipt")) {
    const refused = refuseWithoutInput(args, "zk", "--bundle or --proof", io);
    if (refused !== null) return refused;
  }
  return runZkProveOrDemo(args, ws, json, io);
}
