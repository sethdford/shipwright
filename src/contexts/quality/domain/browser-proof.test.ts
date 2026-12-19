import { describe, expect, test } from "bun:test";
import { evaluateBrowserProof, isAllowedProofUrl, renderBrowserProof } from "./browser-proof";

describe("Computer-Use Behavioral Browser Proof", () => {
  test("SSRF guard allows loopback HTTP and HTTPS while blocking metadata and non-loopback HTTP", () => {
    expect(isAllowedProofUrl("http://127.0.0.1:8787/api/health").ok).toBe(true);
    expect(isAllowedProofUrl("https://shipwright.dev").ok).toBe(true);
    expect(isAllowedProofUrl("http://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(isAllowedProofUrl("http://example.com").ok).toBe(false);
    expect(isAllowedProofUrl("file:///etc/passwd").ok).toBe(false);
  });

  test("evaluates DOM/HTTP markers and forbidden error patterns with SHA-256 digest", () => {
    const pass = evaluateBrowserProof(
      {
        url: "http://127.0.0.1:8787/",
        expectStatus: 200,
        expectText: ["Shipwright"],
        forbidText: ["Uncaught"],
      },
      200,
      "text/html",
      "<html><title>Shipwright</title></html>",
      12.5,
      "abcdef0123456789",
    );
    expect(pass.passed).toBe(true);
    expect(renderBrowserProof(pass)).toContain("PASS HTTP 200");

    const fail = evaluateBrowserProof(
      {
        url: "http://127.0.0.1:8787/",
        expectStatus: 200,
        expectText: ["Missing"],
        forbidText: ["Error"],
      },
      200,
      "text/html",
      "<html>Error</html>",
      5,
      "deadbeef",
    );
    expect(fail.passed).toBe(false);
    expect(fail.missingText).toEqual(["Missing"]);
    expect(fail.forbiddenFound).toEqual(["Error"]);
  });
});
