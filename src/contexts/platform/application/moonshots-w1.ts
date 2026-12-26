/**
 * Shipwright v19.0 (ADR-0073): Wave 1 demo checks (M01-M05).
 */

import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { sha256Hex } from "../../../shared/kernel/sha256";
import { provesUnsat } from "../../../shared/kernel/solver";
import { compileEbpfLsmPolicy, evaluateEbpfLsmEvent } from "../../governance";
import {
  computeExpectedReportData,
  detectCheckpointEquivocation,
  expectedCertTbsCanonical,
  expectedQuoteCanonical,
  extractVerifiedCoreBundle,
  formatC2spCheckpointBody,
  formatSignedCheckpointNote,
  generateStarkTraceProof,
  verifySiliconAttestation,
  verifyStarkTraceProof,
  verifyWitnessQuorum,
} from "../../quality";

export interface MoonshotCheckResult {
  readonly id: string;
  readonly wave: 1 | 2 | 3 | 4;
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

const fixtureSig = (pub: string, msg: string) => sha256Hex(`demo-fixture-sig|${pub}|${msg}`);
const verifyFixtureSig = (pub: string, msg: string, sig: string) => fixtureSig(pub, msg) === sig;

function buildDemoCert(
  subject: string,
  issuer: string,
  pub: string,
  isCa: boolean,
  signerPub: string,
) {
  const meta = {
    subject,
    issuer,
    publicKeyPem: pub,
    fingerprintSha256: sha256Hex(pub),
    notBeforeIso: "2026-01-01T00:00:00Z",
    notAfterIso: "2027-12-31T23:59:59Z",
    isCa,
  };
  const tbs = expectedCertTbsCanonical(meta);
  return { ...meta, tbsCanonical: tbs, signatureHex: fixtureSig(signerPub, tbs) };
}

function buildDemoQuote(rootPub: string, leafPub: string, meas: string) {
  const nonce = "moonshot-nonce-1234567890";
  const digest = sha256Hex("receipt-v19");
  const rd = computeExpectedReportData(nonce, digest);
  const base = {
    schema: "silicon-quote-v1" as const,
    vendor: "amd-sev-snp" as const,
    measurementSha256: meas,
    tcbSvn: 4,
    debugEnabled: false,
    reportDataSha256: rd,
  };
  const qCan = expectedQuoteCanonical(base);
  return {
    ...base,
    nonce,
    receiptDigest: digest,
    quoteCanonical: qCan,
    quoteSignatureHex: fixtureSig(leafPub, qCan),
    certChain: [
      buildDemoCert("VCEK", "ARK", leafPub, false, rootPub),
      buildDemoCert("ARK", "ARK", rootPub, true, rootPub),
    ],
  };
}

function checkM01(): MoonshotCheckResult {
  const [rootPub, leafPub, meas] = ["ARK-DEMO-PUB", "VCEK-DEMO-PUB", sha256Hex("enclave-v19")];
  const res = verifySiliconAttestation(
    buildDemoQuote(rootPub, leafPub, meas),
    {
      vendor: "amd-sev-snp",
      trustedRootFingerprints: [sha256Hex(rootPub)],
      allowedMeasurements: [meas],
      minTcbSvn: 3,
      requireDebugDisabled: true,
      nowIso: "2026-12-26T12:00:00Z",
    },
    verifyFixtureSig,
  );
  return {
    id: "M01",
    wave: 1,
    name: "Silicon-Rooted Remote Attestation",
    passed: res.verified,
    detail: `chain=${res.chainLength} bound=${res.reportDataBound} (demo-fixture)`,
  };
}

async function checkM04(ws: WorkspaceStore): Promise<MoonshotCheckResult> {
  const lsmPol = {
    policyId: "sw-v19",
    allowedBinaries: ["/usr/bin/bun"],
    deniedPathPrefixes: ["/etc/"],
    allowedEgressCidrs: ["127.0.0.1/32"],
    blockMetadataImds: true,
    defaultDeny: true,
  };
  const ok =
    (await provesUnsat(ws, compileEbpfLsmPolicy(lsmPol).soundnessSmt2)) &&
    !evaluateEbpfLsmEvent(lsmPol, { hook: "socket_connect", remoteIp: "169.254.169.254" }).allowed;
  return {
    id: "M04",
    wave: 1,
    name: "eBPF LSM Policy Compiler",
    passed: ok,
    detail: `z3AndImds=${ok}`,
  };
}

function checkM05(): MoonshotCheckResult {
  const body = { origin: "shipwright.dev/tlog", treeSize: 10, rootHashHex: sha256Hex("root-10") };
  const can = formatC2spCheckpointBody(body);
  const note = formatSignedCheckpointNote(body, [
    { witnessName: "w1", keyId: "k1", signatureHex: fixtureSig("p1", can) },
    { witnessName: "w2", keyId: "k2", signatureHex: fixtureSig("p2", can) },
  ]);
  const witnesses = [
    { name: "w1", keyId: "k1", publicKeyPem: "p1" },
    { name: "w2", keyId: "k2", publicKeyPem: "p2" },
  ];
  const q = verifyWitnessQuorum(note, witnesses, 2, verifyFixtureSig);
  const eq = detectCheckpointEquivocation(body, {
    ...body,
    rootHashHex: sha256Hex("evil"),
  }).equivocated;
  return {
    id: "M05",
    wave: 1,
    name: "C2SP Multi-Witness Quorum",
    passed: q.verified && eq,
    detail: `quorum=${q.validWitnessCount}/${q.threshold} equiv=${eq} (demo-fixture)`,
  };
}

export async function runWave1Checks(ws: WorkspaceStore): Promise<MoonshotCheckResult[]> {
  const m2Ok = await provesUnsat(ws, extractVerifiedCoreBundle().equivalenceSmt2);
  const m3 = verifyStarkTraceProof(generateStarkTraceProof(42n, 3n, 7n, 16, 8));
  return [
    checkM01(),
    {
      id: "M02",
      wave: 1,
      name: "Verified Core Extraction",
      passed: m2Ok,
      detail: `z3Unsat=${m2Ok}`,
    },
    {
      id: "M03",
      wave: 1,
      name: "Goldilocks STARK/FRI Prover",
      passed: m3.verified,
      detail: `queries=${m3.queriesChecked}`,
    },
    await checkM04(ws),
    checkM05(),
  ];
}
