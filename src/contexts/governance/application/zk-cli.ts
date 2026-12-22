/**
 * Shipwright v17.0 Pillar 2 (ADR-0042): F2 CLI handler for `shipwright zk`.
 *
 * Generates Zero-Knowledge Selective-Disclosure Merkle + Fiat-Shamir + WOTS-SHA256-w16
 * audit proofs from real compliance bundles / supply-chain receipts or built-in claims,
 * proves zero leakage of confidential leaves, and verifies proofs offline fail-closed.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { checkReceiptSeal, withSealCheck } from "../../../shared/kernel/receipt-seal";
import {
  createZkDisclosureProof,
  disclosureSealDigest,
  type ZkClaimEntry,
  type ZkDisclosureProof,
} from "../domain/zk-disclosure";
import { verifyZkDisclosureProof, type ZkVerifyPolicy } from "../domain/zk-disclosure-verify";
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

const SENSITIVE_KEY_RE =
  /secret|private|digest|hash|sha256|merkle|controls|revenue|ssn|pii|password|token|api[_-]?key|email|sbom|credential|salary|vault|ddl|key/i;

function randomWitnessSeed(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function extractClaimsFromBundle(
  parsed: unknown,
  discloseSet: ReadonlySet<string> | null,
): readonly ZkClaimEntry[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const obj = parsed as Record<string, unknown>;
  const claimsObj =
    obj.claims && typeof obj.claims === "object" && !Array.isArray(obj.claims)
      ? (obj.claims as Record<string, unknown>)
      : obj;
  const entries: ZkClaimEntry[] = [];
  for (const [k, v] of Object.entries(claimsObj)) {
    const val = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
    const confidential = discloseSet ? !discloseSet.has(k) : SENSITIVE_KEY_RE.test(k);
    entries.push({ key: k, value: val, confidential });
  }
  return entries;
}

async function checkProof(proof: ZkDisclosureProof, ws: WorkspaceStore, policy: ZkVerifyPolicy) {
  const integrity = verifyZkDisclosureProof(proof, policy);
  const digest = integrity.verified ? disclosureSealDigest(proof) : "";
  const seal = await checkReceiptSeal(ws.receiptKeys, "disclosure", digest, proof?.seal);
  return withSealCheck(integrity, seal);
}

async function runZkVerifyFile(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCliIO,
): Promise<number> {
  const proofPath = flagVal(args, "--proof");
  if (!proofPath) return emitZkFail(io, json, "zk verify [FAIL]: --proof <file.json> is required");
  const raw = await ws.readText(proofPath).catch(() => null);
  if (!raw) return emitZkFail(io, json, `zk verify [FAIL]: cannot read ${proofPath}`);
  try {
    const proof = JSON.parse(raw) as ZkDisclosureProof;
    const expectedMerkleRoot = flagVal(args, "--expected-root");
    const trustedPublicKeyHex = flagVal(args, "--trusted-pubkey");
    const res = await checkProof(proof, ws, {
      ...(expectedMerkleRoot !== undefined ? { expectedMerkleRoot } : {}),
      ...(trustedPublicKeyHex !== undefined ? { trustedPublicKeyHex } : {}),
    });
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
  discloseSet: ReadonlySet<string> | null,
  ws: WorkspaceStore,
): Promise<
  | { readonly ok: true; readonly claims: readonly ZkClaimEntry[] }
  | { readonly ok: false; readonly err: string }
> {
  if (!bundlePath) return { ok: true, claims: DEMO_CLAIMS };
  const raw = await ws.readText(bundlePath).catch(() => null);
  if (!raw) return { ok: false, err: `zk prove [FAIL]: cannot read ${bundlePath}` };
  try {
    const claims = extractClaimsFromBundle(JSON.parse(raw), discloseSet);
    if (claims.length === 0) {
      return { ok: false, err: `zk prove [FAIL]: bundle ${bundlePath} contains no claims` };
    }
    return { ok: true, claims };
  } catch {
    return { ok: false, err: `zk prove [FAIL]: invalid JSON in ${bundlePath}` };
  }
}

function checkNoConfidentialLeak(
  rawProof: string,
  claims: readonly ZkClaimEntry[],
  disclosedKeys: ReadonlySet<string>,
): boolean {
  for (const c of claims) {
    if (disclosedKeys.has(c.key) && !c.confidential) continue;
    if (c.value.length >= 4 && rawProof.includes(c.value)) return false;
  }
  return true;
}

function buildAndAuditZkProof(
  statementId: string,
  claims: readonly ZkClaimEntry[],
  discloseKeys: readonly string[],
) {
  const proof = createZkDisclosureProof({
    statementId,
    claims,
    discloseKeys,
    witnessSeed: randomWitnessSeed(),
  });
  const verified = verifyZkDisclosureProof(proof);
  const tamperRejected =
    proof.disclosures.length > 0 &&
    !verifyZkDisclosureProof({
      ...proof,
      disclosures: proof.disclosures.map((d, i) => (i === 0 ? { ...d, value: "FORGED" } : d)),
    }).verified;
  const zeroConfidentialLeak = checkNoConfidentialLeak(
    JSON.stringify(proof),
    claims,
    new Set(proof.disclosures.map((d) => d.key)),
  );
  return { proof, verified, tamperRejected, zeroConfidentialLeak };
}

/** Sample claims are never sealed, so a demo file cannot pass as a real disclosure. */
async function persistZkProof(
  ws: WorkspaceStore,
  proof: ZkDisclosureProof,
  sealIt: boolean,
  explicitOut: string | undefined,
): Promise<
  { readonly ok: true; readonly outPath?: string } | { readonly ok: false; readonly err: string }
> {
  const outPath = explicitOut ?? (ws.home ? `${ws.home}/.shipwright/v17-zk-proof.json` : undefined);
  if (!outPath) return { ok: true };
  if (sealIt && !ws.receiptKeys) return { ok: false, err: "zk prove [FAIL]: no receipt keyring" };
  const seal = sealIt
    ? await ws.receiptKeys?.seal("disclosure", disclosureSealDigest(proof))
    : undefined;
  try {
    await ws.writeText(outPath, `${JSON.stringify(seal ? { ...proof, seal } : proof, null, 2)}\n`);
    return { ok: true, outPath };
  } catch {
    return explicitOut
      ? { ok: false, err: `zk prove [FAIL]: cannot write ${explicitOut}` }
      : { ok: true };
  }
}

function parseDiscloseList(args: readonly string[]): readonly string[] | null {
  const raw = flagVal(args, "--disclose");
  return raw
    ? raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : null;
}

function summarizeAudit(res: ReturnType<typeof buildAndAuditZkProof>) {
  return {
    disclosedCount: res.verified.disclosedCount,
    redactedLeafCount: res.verified.redactedLeafCount,
    zeroConfidentialLeak: res.zeroConfidentialLeak,
    tamperRejected: res.tamperRejected,
    merkleRoot: res.proof.merkleRoot,
    wotsPublicKeyHex: res.proof.wotsSignature.wotsPublicKeyHex,
  };
}

async function runZkProveOrDemo(
  args: readonly string[],
  ws: WorkspaceStore,
  json: boolean,
  io: ZkCliIO,
): Promise<number> {
  const bundlePath = flagVal(args, "--bundle") ?? flagVal(args, "--receipt");
  const explicit = parseDiscloseList(args);
  const loaded = await loadZkClaims(bundlePath, explicit ? new Set(explicit) : null, ws);
  if (!loaded.ok) return emitZkFail(io, json, loaded.err);
  const keys = explicit ?? loaded.claims.filter((c) => !c.confidential).map((c) => c.key);
  const res = buildAndAuditZkProof(
    bundlePath ? `bundle:${bundlePath}` : "shipwright-v17-zk-audit",
    loaded.claims,
    keys,
  );
  const passed = res.verified.verified && res.tamperRejected && res.zeroConfidentialLeak;
  const saved = passed
    ? await persistZkProof(ws, res.proof, bundlePath !== undefined, flagVal(args, "--out"))
    : { ok: true as const };
  if (!saved.ok) return emitZkFail(io, json, saved.err);
  if (passed) await bumpV17ZkTelemetry(ws);
  const report = {
    schema: "zk-disclosure-report-1",
    passed,
    sampleData: !bundlePath,
    ...summarizeAudit(res),
    ...(saved.outPath ? { proofPath: saved.outPath } : {}),
  };
  io.out(
    json
      ? JSON.stringify(report, null, 2)
      : `zk [${passed ? "PASS" : "FAIL"}]: disclosed=${report.disclosedCount} redacted=${report.redactedLeafCount} zeroLeak=${res.zeroConfidentialLeak} tamperRejected=${res.tamperRejected}`,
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
      "Usage: shipwright zk <prove [--bundle file.json] [--disclose k1,k2] [--out proof.json] | verify --proof file.json [--expected-root hex] [--trusted-pubkey hex] | --circuit [--debits a,b --credits c,d | --prove-slo --observed X --limit L] [--verify-circuit file.json | --verify-slo file.json] | demo> [--json]",
    );
    return 0;
  }
  if (
    args.includes("--circuit") ||
    args.includes("--verify-circuit") ||
    args.includes("--prove-slo") ||
    args.includes("--verify-slo")
  ) {
    return runZkCircuitMode(args, ws, json, io);
  }
  const sub = args.find((a) => !a.startsWith("-"));
  if (sub === "verify" || args.includes("--proof")) {
    return runZkVerifyFile(args, ws, json, io);
  }
  if (sub && sub !== "prove" && sub !== "demo") {
    return emitZkFail(io, json, `zk [FAIL]: unknown subcommand '${sub}'`);
  }
  return runZkProveOrDemo(args, ws, json, io);
}
