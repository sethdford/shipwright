import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject, sign, verify } from "node:crypto";
import { compileEbpfLsmPolicy, evaluateEbpfLsmEvent } from "../contexts/governance";
import {
  type AttestationCert,
  computeExpectedReportData,
  detectCheckpointEquivocation,
  expectedCertTbsCanonical,
  expectedQuoteCanonical,
  extractVerifiedCoreBundle,
  formatC2spCheckpointBody,
  formatSignedCheckpointNote,
  generateStarkTraceProof,
  type SiliconQuote,
  verifySiliconAttestation,
  verifyStarkTraceProof,
  verifyWitnessQuorum,
  type WitnessIdentity,
} from "../contexts/quality";
import { sha256Hex } from "../shared/kernel/sha256";
import { solverAnswer } from "../shared/kernel/solver";

function genEd25519() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  return { pubPem, privateKey, fp: sha256Hex(pubPem) };
}

function edSign(privateKey: KeyObject, msg: string): string {
  return sign(null, Buffer.from(msg, "utf8"), privateKey).toString("hex");
}

function edVerify(pubPem: string, msg: string, sigHex: string): boolean {
  try {
    return verify(null, Buffer.from(msg, "utf8"), pubPem, Buffer.from(sigHex, "hex"));
  } catch {
    return false;
  }
}

function runRealZ3(smt2: string): "sat" | "unsat" | "unknown" {
  const out = execFileSync("z3", ["-in"], { input: smt2, encoding: "utf8", timeout: 15_000 });
  return solverAnswer(out);
}

describe("Wave 1 Moonshots 1-5: Real Crypto & Live Z3 E2E Proof", () => {
  test("M1 Silicon Attestation: real Ed25519 3-tier cert chain passes & hostile mutations fail closed", () => {
    const root = genEd25519();
    const inter = genEd25519();
    const leaf = genEd25519();
    const mkCert = (
      subject: string,
      issuer: string,
      pubPem: string,
      fp: string,
      isCa: boolean,
      signerKey: typeof root.privateKey,
    ): AttestationCert => {
      const meta = {
        subject,
        issuer,
        publicKeyPem: pubPem,
        fingerprintSha256: fp,
        notBeforeIso: "2026-01-01T00:00:00Z",
        notAfterIso: "2027-12-31T23:59:59Z",
        isCa,
      };
      const tbs = expectedCertTbsCanonical(meta);
      return {
        ...meta,
        tbsCanonical: tbs,
        signatureHex: edSign(signerKey, tbs),
      };
    };
    const rootCert = mkCert("AMD-ARK", "AMD-ARK", root.pubPem, root.fp, true, root.privateKey);
    const interCert = mkCert("AMD-ASK", "AMD-ARK", inter.pubPem, inter.fp, true, root.privateKey);
    const leafCert = mkCert("AMD-VCEK", "AMD-ASK", leaf.pubPem, leaf.fp, false, inter.privateKey);
    const nonce = "nonce-2026-12-26-abcdef";
    const receiptDigest = sha256Hex("receipt-payload-v19");
    const measurement = sha256Hex("enclave-image-v19");
    const reportDataSha256 = computeExpectedReportData(nonce, receiptDigest);
    const quoteCanonical = expectedQuoteCanonical({
      schema: "silicon-quote-v1",
      vendor: "amd-sev-snp",
      measurementSha256: measurement,
      tcbSvn: 4,
      debugEnabled: false,
      reportDataSha256,
    });
    const quote: SiliconQuote = {
      schema: "silicon-quote-v1",
      vendor: "amd-sev-snp",
      measurementSha256: measurement,
      tcbSvn: 4,
      debugEnabled: false,
      reportDataSha256,
      nonce,
      receiptDigest,
      quoteCanonical,
      quoteSignatureHex: edSign(leaf.privateKey, quoteCanonical),
      certChain: [leafCert, interCert, rootCert],
    };
    const policy = {
      vendor: "amd-sev-snp" as const,
      trustedRootFingerprints: [root.fp],
      allowedMeasurements: [measurement],
      minTcbSvn: 3,
      requireDebugDisabled: true,
      nowIso: "2026-12-26T12:00:00Z",
    };
    expect(verifySiliconAttestation(quote, policy, edVerify).verified).toBe(true);
    // Hostile: debug enabled
    expect(
      verifySiliconAttestation({ ...quote, debugEnabled: true }, policy, edVerify).verified,
    ).toBe(false);
    // Hostile: tampered quote signature
    expect(
      verifySiliconAttestation({ ...quote, quoteSignatureHex: "00".repeat(64) }, policy, edVerify)
        .verified,
    ).toBe(false);
    // Hostile: untrusted root
    expect(
      verifySiliconAttestation(
        quote,
        { ...policy, trustedRootFingerprints: ["ff".repeat(32)] },
        edVerify,
      ).verified,
    ).toBe(false);
  });

  test("M2 Verified Extraction: real Z3 proves UNSAT equivalence & catches mutated Rust/Lean predicate (SAT)", () => {
    const clean = extractVerifiedCoreBundle();
    expect(clean.rustModule).toContain("#![no_std]");
    expect(clean.leanModule).toContain("namespace ShipwrightExtracted");
    expect(runRealZ3(clean.equivalenceSmt2)).toBe("unsat");

    const drifted = extractVerifiedCoreBundle({
      leaseTakeoverAllowed: "(and (> nowMs expiresAtMs) (>= epoch 1))",
    });
    expect(runRealZ3(drifted.equivalenceSmt2)).toBe("sat");
  });

  test("M3 Goldilocks STARK/FRI Prover: valid execution trace verifies & tampered trace/boundary/path fails", () => {
    const proof = generateStarkTraceProof(42n, 3n, 7n, 16, 8);
    const ok = verifyStarkTraceProof(proof);
    expect(ok.verified).toBe(true);
    expect(ok.queriesChecked).toBe(8);

    const badFinal = {
      ...proof,
      publicInputs: { ...proof.publicInputs, finalState: "999999" },
    };
    expect(verifyStarkTraceProof(badFinal).verified).toBe(false);

    const badOpening = {
      ...proof,
      openings: proof.openings.map((o, i) => (i === 0 ? { ...o, nextVal: "12345" } : o)),
    };
    expect(verifyStarkTraceProof(badOpening).verified).toBe(false);
  });

  test("M4 eBPF LSM Policy Compiler: real Z3 proves UNSAT soundness & blocks traversal/IMDS/execve", () => {
    const policy = {
      policyId: "sw-sandbox-v19",
      allowedBinaries: ["/usr/bin/bun", "/usr/bin/git"],
      deniedPathPrefixes: ["/etc/", ".env"],
      allowedEgressCidrs: ["127.0.0.1/32"],
      blockMetadataImds: true,
      defaultDeny: true,
    };
    const compiled = compileEbpfLsmPolicy(policy);
    expect(runRealZ3(compiled.soundnessSmt2)).toBe("unsat");
    expect(
      evaluateEbpfLsmEvent(policy, { hook: "bprm_check_security", binary: "/usr/bin/bun" }).allowed,
    ).toBe(true);
    expect(
      evaluateEbpfLsmEvent(policy, { hook: "bprm_check_security", binary: "/usr/bin/curl" })
        .allowed,
    ).toBe(false);
    expect(
      evaluateEbpfLsmEvent(policy, { hook: "file_open", path: "src/../.github/workflows/ci.yml" })
        .allowed,
    ).toBe(false);
    expect(
      evaluateEbpfLsmEvent(policy, { hook: "socket_connect", remoteIp: "169.254.169.254" }).allowed,
    ).toBe(false);
  });

  test("M5 Multi-Witness C2SP Quorum: 2-of-3 Ed25519 passes, duplicate witness rejected, split-view detected", () => {
    const w1 = genEd25519();
    const w2 = genEd25519();
    const w3 = genEd25519();
    const witnesses: WitnessIdentity[] = [
      { name: "witness-a", keyId: w1.fp.slice(0, 16), publicKeyPem: w1.pubPem },
      { name: "witness-b", keyId: w2.fp.slice(0, 16), publicKeyPem: w2.pubPem },
      { name: "witness-c", keyId: w3.fp.slice(0, 16), publicKeyPem: w3.pubPem },
    ];
    const body = { origin: "shipwright.dev/tlog", treeSize: 42, rootHashHex: sha256Hex("root-42") };
    const canonical = formatC2spCheckpointBody(body);
    const note = formatSignedCheckpointNote(body, [
      {
        witnessName: "witness-a",
        keyId: w1.fp.slice(0, 16),
        signatureHex: edSign(w1.privateKey, canonical),
      },
      {
        witnessName: "witness-b",
        keyId: w2.fp.slice(0, 16),
        signatureHex: edSign(w2.privateKey, canonical),
      },
    ]);
    expect(verifyWitnessQuorum(note, witnesses, 2, edVerify).verified).toBe(true);
    // Hostile: duplicate witness trying to satisfy threshold=2 alone
    const dupNote = formatSignedCheckpointNote(body, [
      {
        witnessName: "witness-a",
        keyId: w1.fp.slice(0, 16),
        signatureHex: edSign(w1.privateKey, canonical),
      },
      {
        witnessName: "witness-a",
        keyId: w1.fp.slice(0, 16),
        signatureHex: edSign(w1.privateKey, canonical),
      },
    ]);
    expect(verifyWitnessQuorum(dupNote, witnesses, 2, edVerify).verified).toBe(false);
    // Hostile: split-view equivocation at same treeSize
    const split = detectCheckpointEquivocation(body, {
      ...body,
      rootHashHex: sha256Hex("evil-42"),
    });
    expect(split.equivocated).toBe(true);
  });
});
