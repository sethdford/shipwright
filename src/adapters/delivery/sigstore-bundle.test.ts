import { describe, expect, test } from "bun:test";
import fixture from "../../testing/fixtures/sigstore-chain.json";
import {
  SIGSTORE_BUNDLE_MEDIA_TYPE,
  type SigstoreBundle,
  signKeylessSigstoreBundle,
} from "./sigstore-bundle";
import { verifySigstoreBundle } from "./sigstore-verify";

const ISSUER = "https://token.actions.githubusercontent.com";
const SUBJECT = "https://github.com/acme/widgets/.github/workflows/release.yml@refs/heads/main";
const POLICY = {
  expectedIssuer: ISSUER,
  expectedSubjectPattern: /^https:\/\/github\.com\/acme\/widgets\//,
  chainPem: fixture.chain,
};

function bundleWith(certificatePem: string, over: Partial<SigstoreBundle> = {}): SigstoreBundle {
  return {
    mediaType: SIGSTORE_BUNDLE_MEDIA_TYPE,
    verificationMaterial: {
      publicKeyPem: "",
      certificatePem,
      oidcIssuer: ISSUER,
      oidcSubject: SUBJECT,
      tlogEntries: [
        {
          logIndex: 42019,
          logId: "log",
          integratedTime: Math.floor(Date.now() / 1000) + 86_400,
          bodyDigestSha256: "",
        },
      ],
    },
    dsseEnvelope: {
      payloadType: "application/vnd.in-toto+json",
      payload: fixture.payload,
      signatures: [{ keyid: "k", sig: fixture.signature }],
    },
    ...over,
  };
}

/** Answers as Fulcio and Rekor would, with a certificate nobody issued. */
const fakeSigstore = (async (input: RequestInfo | URL) =>
  String(input).includes("/signingCert")
    ? Response.json({
        certificatePem: "-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----",
      })
    : Response.json({ u: { logIndex: 1, integratedTime: 1_790_000_000 } })) as typeof fetch;

describe("Sigstore bundle verification", () => {
  test("accepts a certificate issued by the trusted authority and reads the identity from it", () => {
    for (const leaf of [fixture.leaf, fixture.leafIssuerV1Only]) {
      const res = verifySigstoreBundle(bundleWith(leaf), POLICY);
      expect(res).toEqual({
        ok: true,
        value: {
          verified: true,
          logIndex: 42019,
          oidcIssuer: ISSUER,
          oidcSubject: SUBJECT,
          transparencyLogChecked: false,
        },
      });
    }
  });

  test("refuses a bundle that only claims an identity in its own text fields", async () => {
    const forged = await signKeylessSigstoreBundle({
      payloadBase64: fixture.payload,
      oidcToken: "anything",
      oidcIssuer: ISSUER,
      oidcSubject: SUBJECT,
      fetchImpl: fakeSigstore,
    });
    expect(forged.ok).toBe(true);
    if (forged.ok) expect(verifySigstoreBundle(forged.value, POLICY).ok).toBe(false);
  });

  test("refuses the same certificate from another authority, and the public chain by default", () => {
    expect(verifySigstoreBundle(bundleWith(fixture.leafFromOtherCa), POLICY).ok).toBe(false);
    const { chainPem: _, ...publicPolicy } = POLICY;
    expect(verifySigstoreBundle(bundleWith(fixture.leaf), publicPolicy).ok).toBe(false);
  });

  test("ignores the bundle's own subject and issuer when the certificate disagrees", () => {
    const wrong = verifySigstoreBundle(bundleWith(fixture.leaf), {
      ...POLICY,
      expectedSubjectPattern: /^https:\/\/github\.com\/other\//,
    });
    expect(wrong.ok).toBe(false);
    const issuer = verifySigstoreBundle(bundleWith(fixture.leaf), {
      ...POLICY,
      expectedIssuer: "https://issuer.test",
    });
    expect(issuer.ok).toBe(false);
  });

  test("refuses a changed payload and a log time outside the certificate's validity", () => {
    const base = bundleWith(fixture.leaf);
    const payload = Buffer.from('{"runId":"run-99","testsPassed":false}').toString("base64");
    const changed = { ...base, dsseEnvelope: { ...base.dsseEnvelope, payload } };
    expect(verifySigstoreBundle(changed, POLICY).ok).toBe(false);
    const old = {
      ...base,
      verificationMaterial: {
        ...base.verificationMaterial,
        tlogEntries: [
          { logIndex: 1, logId: "log", integratedTime: 1_000_000_000, bodyDigestSha256: "" },
        ],
      },
    };
    expect(verifySigstoreBundle(old, POLICY).ok).toBe(false);
  });
});
