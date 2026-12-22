/**
 * Verifies a keyless Sigstore bundle against a pinned certificate authority (ADR-0043).
 *
 * The signer's identity is read from the certificate, never from the bundle's own text fields.
 * Transparency-log inclusion is not checked, so the result says so.
 */
import { verify as nodeVerify, X509Certificate } from "node:crypto";
import { err, ok, type Result } from "../../shared/kernel/result";
import { SIGSTORE_BUNDLE_MEDIA_TYPE, type SigstoreBundle } from "./sigstore-bundle";
import { FULCIO_CHAIN_PEM } from "./sigstore-roots";

export interface SigstorePolicy {
  readonly expectedIssuer: string;
  readonly expectedSubjectPattern: RegExp;
  /** Issuing CA first, root last. Defaults to the public Fulcio chain. */
  readonly chainPem?: readonly string[];
}

export interface VerifiedSigstoreIdentity {
  readonly verified: true;
  readonly logIndex: number;
  readonly oidcIssuer: string;
  readonly oidcSubject: string;
  readonly transparencyLogChecked: false;
}

interface DerNode {
  readonly tag: number;
  readonly body: Uint8Array;
}

/** OID 1.3.6.1.4.1.57264.1.1 (issuer, raw text) and .1.8 (issuer, DER UTF8String). */
const ISSUER_V1 = "2b0601040183bf300101";
const ISSUER_V2 = "2b0601040183bf300108";
const TAG_OID = 0x06;
const TAG_OCTETS = 0x04;
const TAG_UTF8 = 0x0c;
const TAG_SEQUENCE = 0x30;
const TAG_EXTENSIONS = 0xa3;

function readDer(bytes: Uint8Array): readonly DerNode[] {
  const nodes: DerNode[] = [];
  let at = 0;
  while (at < bytes.length) {
    const tag = bytes[at] ?? 0;
    let length = bytes[at + 1] ?? 0;
    let start = at + 2;
    if (length & 0x80) {
      const count = length & 0x7f;
      if (count === 0 || count > 4) throw new Error("unsupported DER length");
      length = 0;
      for (let i = 0; i < count; i++) length = length * 256 + (bytes[start + i] ?? 0);
      start += count;
    }
    if (start + length > bytes.length) throw new Error("truncated DER");
    nodes.push({ tag, body: bytes.subarray(start, start + length) });
    at = start + length;
  }
  return nodes;
}

function extensionValue(cert: X509Certificate, oidHex: string): Uint8Array | null {
  const certificate = readDer(new Uint8Array(cert.raw))[0];
  const tbs = certificate ? readDer(certificate.body)[0] : undefined;
  const wrapper = tbs ? readDer(tbs.body).find((n) => n.tag === TAG_EXTENSIONS) : undefined;
  const list = wrapper ? readDer(wrapper.body)[0] : undefined;
  for (const ext of list ? readDer(list.body) : []) {
    if (ext.tag !== TAG_SEQUENCE) continue;
    const parts = readDer(ext.body);
    const oid = parts[0];
    if (oid?.tag !== TAG_OID || Buffer.from(oid.body).toString("hex") !== oidHex) continue;
    return parts.find((p) => p.tag === TAG_OCTETS)?.body ?? null;
  }
  return null;
}

function certificateIssuer(cert: X509Certificate): string | null {
  const v2 = extensionValue(cert, ISSUER_V2);
  const text = v2 ? readDer(v2).find((n) => n.tag === TAG_UTF8)?.body : null;
  const raw = text ?? extensionValue(cert, ISSUER_V1);
  return raw ? Buffer.from(raw).toString("utf8") : null;
}

/** Fulcio puts exactly one identity in the certificate; anything else is refused. */
function certificateSubject(cert: X509Certificate): string | null {
  const m = /^(?:URI|email):([^\s,"]+)$/.exec(cert.subjectAltName ?? "");
  return m?.[1] ?? null;
}

function chainError(leaf: X509Certificate, chainPem: readonly string[]): string | null {
  const chain = chainPem.map((pem) => new X509Certificate(pem));
  const root = chain[chain.length - 1];
  if (!root) return "No trusted certificate authority is configured";
  let current = leaf;
  for (const ca of chain) {
    if (!ca.ca || !current.checkIssued(ca) || !current.verify(ca.publicKey)) {
      return "Certificate was not issued by the trusted Sigstore authority";
    }
    current = ca;
  }
  return root.verify(root.publicKey) ? null : "Trusted root certificate is not self-signed";
}

function identityError(
  issuer: string | null,
  subject: string | null,
  policy: SigstorePolicy,
): string | null {
  if (issuer !== policy.expectedIssuer) {
    return `OIDC issuer mismatch: expected ${policy.expectedIssuer}, certificate says ${issuer ?? "nothing"}`;
  }
  if (!subject || !policy.expectedSubjectPattern.test(subject)) {
    return `OIDC subject denied by policy: ${subject ?? "none in certificate"}`;
  }
  return null;
}

function signedInsideValidity(cert: X509Certificate, integratedTime: number): boolean {
  const at = integratedTime * 1000;
  return at >= Date.parse(cert.validFrom) && at <= Date.parse(cert.validTo);
}

function verifyParsed(
  bundle: SigstoreBundle,
  policy: SigstorePolicy,
): Result<VerifiedSigstoreIdentity, string> {
  const leaf = new X509Certificate(bundle.verificationMaterial.certificatePem);
  const badChain = chainError(leaf, policy.chainPem ?? FULCIO_CHAIN_PEM);
  if (badChain) return err(badChain);
  const issuer = certificateIssuer(leaf);
  const subject = certificateSubject(leaf);
  const badIdentity = identityError(issuer, subject, policy);
  if (badIdentity) return err(badIdentity);
  const sig = bundle.dsseEnvelope.signatures[0]?.sig;
  if (!sig) return err("Sigstore DSSE envelope has no signatures");
  const entry = bundle.verificationMaterial.tlogEntries[0];
  if (!entry) return err("Sigstore bundle has no Rekor transparency log entry");
  if (!signedInsideValidity(leaf, entry.integratedTime)) {
    return err("Log entry time is outside the certificate's validity");
  }
  const payload = Buffer.from(bundle.dsseEnvelope.payload, "utf8");
  if (!nodeVerify(null, payload, leaf.publicKey, Buffer.from(sig, "base64"))) {
    return err("Cryptographic Ed25519 signature verification failed");
  }
  return ok({
    verified: true,
    logIndex: entry.logIndex,
    oidcIssuer: issuer ?? "",
    oidcSubject: subject ?? "",
    transparencyLogChecked: false,
  });
}

export function verifySigstoreBundle(
  bundle: SigstoreBundle,
  policy: SigstorePolicy,
): Result<VerifiedSigstoreIdentity, string> {
  if (bundle.mediaType !== SIGSTORE_BUNDLE_MEDIA_TYPE) {
    return err(`Unsupported Sigstore bundle mediaType: ${String(bundle.mediaType)}`);
  }
  try {
    return verifyParsed(bundle, policy);
  } catch (cause) {
    return err(
      `Invalid Sigstore bundle: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
}
