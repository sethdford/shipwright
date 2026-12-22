/** Keyless Sigstore signing and verifying for `shipwright trust` (F2, ADR-0026, ADR-0044). */
import {
  canonicalJson,
  decodePayloadBase64,
  type parseTrustArgs,
} from "../domain/proof-attestation";
import type { TrustIO, TrustPort } from "../trust-ports";

export async function handleSigstoreSign(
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
          transparencyLogChecked: false,
          digestValid,
          trust: stmt?.predicate.trust ?? null,
        },
        null,
        2,
      ),
    );
  } else if (digestValid) {
    io.out(
      `✓ Sigstore bundle verified (commit=${stmt?.predicate.receipt.commitSha}, signer=${res.oidcSubject}; log inclusion not checked)`,
    );
  } else {
    io.err("✗ Sigstore bundle digest mismatch");
  }
  return digestValid ? 0 : 1;
}

export async function handleSigstoreVerify(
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
  if (!action.expectedSubject) {
    io.err(
      "✗ --expected-subject is required: any GitHub workflow can get a Sigstore certificate, so name yours, e.g. '^https://github\\.com/OWNER/REPO/'",
    );
    return 1;
  }
  const res = await port.verifySigstoreBundle(raw, issuer, action.expectedSubject);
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
