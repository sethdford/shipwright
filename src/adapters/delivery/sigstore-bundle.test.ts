import { describe, expect, test } from "bun:test";
import { signKeylessSigstoreBundle, verifySigstoreBundle } from "./sigstore-bundle";

describe("keyless Sigstore/Fulcio OIDC + Rekor ProofReceipt signing", () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/v2/signingCert")) {
      return new Response(
        JSON.stringify({
          certificatePem: "-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----",
        }),
        { status: 200 },
      );
    }
    if (url.includes("/api/v1/log/entries")) {
      return new Response(
        JSON.stringify({
          "uuid-1": { logIndex: 42019, logID: "rekor-prod", integratedTime: 1790000000 },
        }),
        { status: 201 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  test("issues ephemeral keyless DSSE bundle and verifies OIDC identity + Rekor digest", async () => {
    const payloadBase64 = Buffer.from(
      JSON.stringify({ runId: "run-99", testsPassed: true }),
    ).toString("base64");
    const signed = await signKeylessSigstoreBundle({
      payloadBase64,
      oidcToken: "eyJhbGciOiJSUzI1NiJ9.mock.sig",
      oidcIssuer: "https://token.actions.githubusercontent.com",
      oidcSubject:
        "https://github.com/sethdford/shipwright/.github/workflows/ci.yml@refs/heads/main",
      fetchImpl: mockFetch,
    });
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;

    const verified = verifySigstoreBundle(signed.value, {
      expectedIssuer: "https://token.actions.githubusercontent.com",
      expectedSubjectPattern: /^https:\/\/github\.com\/sethdford\/shipwright\//,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.value.logIndex).toBe(42019);

    const wrongIssuer = verifySigstoreBundle(signed.value, {
      expectedIssuer: "https://evil.example.com",
      expectedSubjectPattern: /.*/,
    });
    expect(wrongIssuer.ok).toBe(false);
  });

  test("rejects tampered payload against Rekor digest and signature", async () => {
    const signed = await signKeylessSigstoreBundle({
      payloadBase64: Buffer.from('{"ok":true}').toString("base64"),
      oidcToken: "mock-oidc",
      oidcIssuer: "https://token.actions.githubusercontent.com",
      oidcSubject: "repo:sethdford/shipwright",
      fetchImpl: mockFetch,
    });
    expect(signed.ok).toBe(true);
    if (!signed.ok) return;
    const tampered = {
      ...signed.value,
      dsseEnvelope: {
        ...signed.value.dsseEnvelope,
        payload: Buffer.from('{"ok":false}').toString("base64"),
      },
    };
    expect(
      verifySigstoreBundle(tampered, {
        expectedIssuer: "https://token.actions.githubusercontent.com",
        expectedSubjectPattern: /sethdford\/shipwright/,
      }).ok,
    ).toBe(false);
  });
});
