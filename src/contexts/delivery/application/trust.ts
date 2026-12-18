/** Use case for `shipwright trust` (F2 — depends on ports only). */
import {
  canonicalJson,
  decodePayloadBase64,
  encodePayloadBase64,
  evaluateTrustTier,
  type ProofAttestationStatement,
  parseTrustArgs,
  renderTrustHelp,
  type SignedProofEnvelope,
} from "../domain/proof-attestation";
import type { ProofReceipt } from "../domain/proof-receipt";
import type { TrustPort } from "../trust-ports";

export interface TrustIO {
  out(line: string): void;
  err(line: string): void;
}

async function loadJson<T>(
  path: string,
  label: string,
  port: TrustPort,
  io: TrustIO,
): Promise<T | null> {
  const raw = await port.readText(path);
  if (!raw) {
    io.err(`✗ Could not read ${label}: ${path}`);
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    io.err(`✗ Invalid JSON in ${label}: ${path}`);
    return null;
  }
}

async function handleEvaluate(
  baseRef: string,
  receiptPath: string | undefined,
  json: boolean,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  const scope = await port.gitDiffScope(baseRef);
  const receipt = receiptPath
    ? await loadJson<ProofReceipt>(receiptPath, "receipt", port, io)
    : undefined;
  if (receiptPath && !receipt) return 1;
  const ev = evaluateTrustTier({
    filesChanged: scope.files,
    linesChanged: scope.linesChanged,
    receipt: receipt ?? undefined,
  });
  await port.recordEvent("trust.evaluated", {
    tier: ev.tier,
    policy: ev.policy,
    auto_merge: ev.autoMergeAllowed,
    files: scope.files.length,
    lines: scope.linesChanged,
  });
  if (json) {
    io.out(
      JSON.stringify(
        { ...ev, filesChanged: scope.files.length, linesChanged: scope.linesChanged },
        null,
        2,
      ),
    );
  } else {
    io.out(
      `Tier ${ev.tier} (${ev.policy}) · auto-merge=${ev.autoMergeAllowed} · approvals=${ev.requiredApprovals}`,
    );
    for (const r of ev.reasons) io.out(`  ▸ ${r}`);
  }
  return ev.tier === 2 ? 2 : 0;
}

function buildStatement(receipt: ProofReceipt, port: TrustPort): ProofAttestationStatement {
  const trust = evaluateTrustTier({ filesChanged: [], linesChanged: 0, receipt, signed: true });
  return {
    _type: "https://in-toto.io/Statement/v1",
    predicateType: "https://shipwright.dev/attestation/proof-receipt/v1",
    subject: [
      {
        name: `commit:${receipt.commitSha}`,
        digest: { sha256: port.sha256Hex(canonicalJson(receipt)) },
      },
    ],
    predicate: { receipt, trust, attestedAt: port.nowIso() },
  };
}

async function handleSigstoreSign(
  action: Extract<ReturnType<typeof parseTrustArgs>, { kind: "sign" }>,
  payload: string,
  commitSha: string,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  if (!port.signSigstoreBundle) {
    io.err("✗ Sigstore keyless signing is not configured on this TrustPort");
    return 1;
  }
  const res = await port.signSigstoreBundle(payload, {
    oidcIssuer: action.oidcIssuer,
    oidcSubject: action.oidcSubject,
    fulcioUrl: action.fulcioUrl,
    rekorUrl: action.rekorUrl,
  });
  if (!res.ok) {
    io.err(`✗ Sigstore keyless signing failed: ${res.error}`);
    return 1;
  }
  if (action.outPath) {
    await port.writeText(action.outPath, `${res.value}\n`);
    io.out(`✓ Signed Sigstore OIDC bundle written to ${action.outPath}`);
  } else {
    io.out(res.value);
  }
  await port.recordEvent("trust.attested", { commit: commitSha, alg: "sigstore-oidc" });
  return 0;
}

async function handleSign(
  action: Extract<ReturnType<typeof parseTrustArgs>, { kind: "sign" }>,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  if (!action.receiptPath) {
    io.err("✗ Usage: shipwright trust sign <receipt.json> [--out <attestation.json>] [--sigstore]");
    return 1;
  }
  const receipt = await loadJson<ProofReceipt>(action.receiptPath, "receipt", port, io);
  if (!receipt) return 1;
  const payload = encodePayloadBase64(buildStatement(receipt, port));
  if (action.sigstore) return handleSigstoreSign(action, payload, receipt.commitSha, port, io);
  const sig = await port.signPayload(payload, action.keyId);
  const envelope: SignedProofEnvelope = {
    payloadType: "application/vnd.in-toto+json",
    payload,
    signatures: [sig],
  };
  const serialized = `${JSON.stringify(envelope, null, 2)}\n`;
  if (action.outPath) {
    await port.writeText(action.outPath, serialized);
    io.out(
      `✓ Signed attestation written to ${action.outPath} (alg=${sig.alg}, keyid=${sig.keyid})`,
    );
  } else {
    io.out(serialized.trimEnd());
  }
  await port.recordEvent("trust.attested", {
    commit: receipt.commitSha,
    alg: sig.alg,
    keyid: sig.keyid,
  });
  return 0;
}

function renderSigstoreVerifyResult(
  json: boolean,
  digestValid: boolean,
  res: { logIndex: number; oidcIssuer: string; oidcSubject: string },
  stmt: ReturnType<typeof decodePayloadBase64>,
  io: TrustIO,
): number {
  if (json) {
    io.out(
      JSON.stringify(
        {
          valid: digestValid,
          sigstore: true,
          logIndex: res.logIndex,
          oidcIssuer: res.oidcIssuer,
          oidcSubject: res.oidcSubject,
          digestValid,
          trust: stmt?.predicate.trust ?? null,
        },
        null,
        2,
      ),
    );
  } else if (digestValid) {
    io.out(
      `✓ Sigstore bundle verified (commit=${stmt?.predicate.receipt.commitSha}, rekorLogIndex=${res.logIndex})`,
    );
  } else {
    io.err("✗ Sigstore bundle digest mismatch");
  }
  return digestValid ? 0 : 1;
}

async function handleSigstoreVerify(
  raw: string,
  action: Extract<ReturnType<typeof parseTrustArgs>, { kind: "verify" }>,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  if (!port.verifySigstoreBundle) {
    io.err("✗ Sigstore verification is not configured on this TrustPort");
    return 1;
  }
  const issuer = action.expectedIssuer ?? "https://token.actions.githubusercontent.com";
  const subject = action.expectedSubject ?? "^https://github\\.com/.+";
  const res = await port.verifySigstoreBundle(raw, issuer, subject);
  if (!res.ok) {
    if (action.json) io.out(JSON.stringify({ valid: false, error: res.error }, null, 2));
    else io.err(`✗ Sigstore verification failed: ${res.error}`);
    return 1;
  }
  const stmt = decodePayloadBase64(res.value.payloadBase64);
  const digestValid = Boolean(
    stmt &&
      stmt.subject[0]?.digest.sha256 === port.sha256Hex(canonicalJson(stmt.predicate.receipt)),
  );
  return renderSigstoreVerifyResult(action.json, digestValid, res.value, stmt, io);
}

async function verifyStandardEnvelope(
  env: SignedProofEnvelope,
  json: boolean,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  const stmt = decodePayloadBase64(env.payload ?? "");
  const sig = env.signatures?.[0];
  const sigValid = Boolean(stmt && sig && (await port.verifyPayload(env.payload, sig)));
  const digestValid = Boolean(
    stmt &&
      stmt.subject[0]?.digest.sha256 === port.sha256Hex(canonicalJson(stmt.predicate.receipt)),
  );
  const valid = sigValid && digestValid;
  if (json) {
    io.out(
      JSON.stringify(
        { valid, sigValid, digestValid, trust: stmt?.predicate.trust ?? null },
        null,
        2,
      ),
    );
  } else if (valid) {
    io.out(
      `✓ Attestation verified (commit=${stmt?.predicate.receipt.commitSha}, tier=${stmt?.predicate.trust.tier})`,
    );
  } else {
    io.err(`✗ Attestation verification failed (sigValid=${sigValid}, digestValid=${digestValid})`);
  }
  return valid ? 0 : 1;
}

async function handleVerify(
  action: Extract<ReturnType<typeof parseTrustArgs>, { kind: "verify" }>,
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  if (!action.envelopePath) {
    io.err("✗ Usage: shipwright trust verify <attestation.json> [--json]");
    return 1;
  }
  const raw = await port.readText(action.envelopePath);
  if (!raw) {
    io.err(`✗ Could not read attestation: ${action.envelopePath}`);
    return 1;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    io.err(`✗ Invalid JSON in attestation: ${action.envelopePath}`);
    return 1;
  }
  if (typeof parsed.mediaType === "string" && "dsseEnvelope" in parsed) {
    return handleSigstoreVerify(raw, action, port, io);
  }
  return verifyStandardEnvelope(parsed as unknown as SignedProofEnvelope, action.json, port, io);
}

export async function runTrust(
  args: readonly string[],
  port: TrustPort,
  io: TrustIO,
): Promise<number> {
  const action = parseTrustArgs(args);
  if (action.kind === "help") {
    io.out(renderTrustHelp());
    return 0;
  }
  if (action.kind === "unknown") {
    io.err(`✗ Unknown subcommand: ${action.sub}`);
    return 1;
  }
  if (action.kind === "evaluate")
    return handleEvaluate(action.baseRef, action.receiptPath, action.json, port, io);
  if (action.kind === "sign") return handleSign(action, port, io);
  return handleVerify(action, port, io);
}
