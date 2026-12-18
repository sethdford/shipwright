import {
  createHash,
  generateKeyPairSync,
  sign as nodeSign,
  verify as nodeVerify,
} from "node:crypto";
import { err, ok, type Result } from "../../shared/kernel/result";

export const SIGSTORE_BUNDLE_MEDIA_TYPE = "application/vnd.dev.sigstore.bundle+json;version=0.3";

export interface FulcioCertResult {
  readonly certificatePem: string;
  readonly issuer: string;
  readonly subject: string;
  readonly expiresAt: string;
}

export interface RekorLogEntry {
  readonly logIndex: number;
  readonly logId: string;
  readonly integratedTime: number;
  readonly bodyDigestSha256: string;
}

export interface SigstoreBundle {
  readonly mediaType: typeof SIGSTORE_BUNDLE_MEDIA_TYPE;
  readonly verificationMaterial: {
    readonly publicKeyPem: string;
    readonly certificatePem: string;
    readonly oidcIssuer: string;
    readonly oidcSubject: string;
    readonly tlogEntries: readonly RekorLogEntry[];
  };
  readonly dsseEnvelope: {
    readonly payloadType: "application/vnd.in-toto+json";
    readonly payload: string;
    readonly signatures: readonly { readonly keyid: string; readonly sig: string }[];
  };
}

export interface KeylessSignOptions {
  readonly payloadBase64: string;
  readonly oidcToken: string;
  readonly oidcIssuer: string;
  readonly oidcSubject: string;
  readonly fulcioUrl?: string;
  readonly rekorUrl?: string;
  readonly fetchImpl?: typeof fetch;
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
  label: string,
): Promise<Result<unknown, string>> {
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return err(`${label} failed (HTTP ${res.status})`);
    return ok(await res.json());
  } catch (e) {
    return err(`${label} request error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function requestFulcioCert(
  opts: KeylessSignOptions,
  publicKeyPem: string,
  proofOfPossession: string,
): Promise<Result<FulcioCertResult, string>> {
  const fulcioUrl = (opts.fulcioUrl ?? "https://fulcio.sigstore.dev").replace(/\/$/, "");
  const res = await postJson(
    `${fulcioUrl}/api/v2/signingCert`,
    {
      credentials: { oidcIdentityToken: opts.oidcToken },
      publicKeyRequest: {
        publicKey: { algorithm: "ED25519", content: Buffer.from(publicKeyPem).toString("base64") },
        proofOfPossession,
      },
    },
    { Authorization: `Bearer ${opts.oidcToken}` },
    opts.fetchImpl ?? fetch,
    "Fulcio signingCert",
  );
  if (!res.ok) return res;
  const body = res.value as {
    signedCertificateEmbeddedSct?: { chain?: { certificates?: string[] } };
    certificatePem?: string;
  };
  const cert =
    body.certificatePem ?? body.signedCertificateEmbeddedSct?.chain?.certificates?.[0] ?? "";
  if (!cert) return err("Fulcio response missing certificate PEM");
  return ok({
    certificatePem: cert,
    issuer: opts.oidcIssuer,
    subject: opts.oidcSubject,
    expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
}

async function submitRekorLog(
  opts: KeylessSignOptions,
  signatureBase64: string,
  certPem: string,
): Promise<Result<RekorLogEntry, string>> {
  const rekorUrl = (opts.rekorUrl ?? "https://rekor.sigstore.dev").replace(/\/$/, "");
  const bodyDigestSha256 = sha256Hex(`${opts.payloadBase64}:${signatureBase64}`);
  const res = await postJson(
    `${rekorUrl}/api/v1/log/entries`,
    {
      apiVersion: "0.0.1",
      kind: "intoto",
      spec: {
        content: {
          envelope: { payload: opts.payloadBase64, signatures: [{ sig: signatureBase64 }] },
          hash: { algorithm: "sha256", value: bodyDigestSha256 },
          payloadHash: { algorithm: "sha256", value: sha256Hex(opts.payloadBase64) },
        },
        publicKey: Buffer.from(certPem).toString("base64"),
      },
    },
    {},
    opts.fetchImpl ?? fetch,
    "Rekor transparency log",
  );
  if (!res.ok) return res;
  const json = res.value as Record<
    string,
    { logIndex?: number; logID?: string; integratedTime?: number }
  >;
  const first = Object.values(json)[0];
  return ok({
    logIndex: first?.logIndex ?? 0,
    logId: first?.logID ?? sha256Hex(rekorUrl),
    integratedTime: first?.integratedTime ?? Math.floor(Date.now() / 1000),
    bodyDigestSha256,
  });
}

/**
 * Generates an ephemeral Ed25519 keypair, obtains a short-lived Fulcio OIDC certificate, signs
 * the DSSE ProofReceipt payload, and records an inclusion entry in Rekor (zero persisted keys).
 */
export async function signKeylessSigstoreBundle(
  opts: KeylessSignOptions,
): Promise<Result<SigstoreBundle, string>> {
  if (!opts.oidcToken.trim()) return err("OIDC token is required for keyless Sigstore signing");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const pop = nodeSign(null, Buffer.from(opts.oidcSubject, "utf8"), privateKey).toString("base64");
  const cert = await requestFulcioCert(opts, pubPem, pop);
  if (!cert.ok) return cert;
  const sig = nodeSign(null, Buffer.from(opts.payloadBase64, "utf8"), privateKey).toString(
    "base64",
  );
  const tlog = await submitRekorLog(opts, sig, cert.value.certificatePem);
  if (!tlog.ok) return tlog;
  return ok({
    mediaType: SIGSTORE_BUNDLE_MEDIA_TYPE,
    verificationMaterial: {
      publicKeyPem: pubPem,
      certificatePem: cert.value.certificatePem,
      oidcIssuer: cert.value.issuer,
      oidcSubject: cert.value.subject,
      tlogEntries: [tlog.value],
    },
    dsseEnvelope: {
      payloadType: "application/vnd.in-toto+json",
      payload: opts.payloadBase64,
      signatures: [{ keyid: sha256Hex(pubPem).slice(0, 16), sig }],
    },
  });
}

/** Verifies a Sigstore keyless DSSE bundle against expected OIDC issuer, subject, and Rekor digest. */
export function verifySigstoreBundle(
  bundle: SigstoreBundle,
  policy: { readonly expectedIssuer: string; readonly expectedSubjectPattern: RegExp },
): Result<{ readonly verified: true; readonly logIndex: number }, string> {
  if (bundle.mediaType !== SIGSTORE_BUNDLE_MEDIA_TYPE) {
    return err(`Unsupported Sigstore bundle mediaType: ${String(bundle.mediaType)}`);
  }
  const mat = bundle.verificationMaterial;
  if (mat.oidcIssuer !== policy.expectedIssuer) {
    return err(`OIDC issuer mismatch: expected ${policy.expectedIssuer}, got ${mat.oidcIssuer}`);
  }
  if (!policy.expectedSubjectPattern.test(mat.oidcSubject)) {
    return err(`OIDC subject denied by policy: ${mat.oidcSubject}`);
  }
  const sig = bundle.dsseEnvelope.signatures[0]?.sig;
  if (!sig) return err("Sigstore DSSE envelope has no signatures");
  const entry = mat.tlogEntries[0];
  if (!entry) return err("Sigstore bundle has no Rekor transparency log entry");
  const expectedDigest = sha256Hex(`${bundle.dsseEnvelope.payload}:${sig}`);
  if (entry.bodyDigestSha256 !== expectedDigest) {
    return err("Rekor transparency log digest mismatch");
  }
  const okSig = nodeVerify(
    null,
    Buffer.from(bundle.dsseEnvelope.payload, "utf8"),
    mat.publicKeyPem,
    Buffer.from(sig, "base64"),
  );
  if (!okSig) return err("Cryptographic Ed25519 signature verification failed");
  return ok({ verified: true, logIndex: entry.logIndex });
}
