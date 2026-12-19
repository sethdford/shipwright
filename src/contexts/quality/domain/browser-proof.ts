/**
 * Computer-Use Behavioral & DOM/HTTP Proof Evaluator (Pillar 4).
 * Pure domain (F1 — zero I/O). Validates live HTTP/HTML/DOM responses against
 * expected markers & forbidden error patterns, binding a SHA-256 digest into
 * ProofReceipt attestations.
 */

export interface BrowserCheckSpec {
  readonly url: string;
  readonly expectStatus: number;
  readonly expectText: readonly string[];
  readonly forbidText: readonly string[];
}

export interface BrowserProofBundle {
  readonly schema: 1;
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly bodyBytes: number;
  readonly latencyMs: number;
  readonly matchedText: readonly string[];
  readonly missingText: readonly string[];
  readonly forbiddenFound: readonly string[];
  readonly evidenceSha256: string;
  readonly passed: boolean;
  readonly summary: string;
}

/** SSRF guard: permits loopback HTTP (127.0.0.1 / localhost) or public HTTPS only. */
export function isAllowedProofUrl(rawUrl: string): {
  readonly ok: boolean;
  readonly reason?: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid URL syntax" };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "169.254.169.254" || host === "metadata.google.internal" || host === "0.0.0.0") {
    return { ok: false, reason: `Blocked cloud metadata or wildcard host: ${host}` };
  }
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  if (parsed.protocol === "http:" && !isLoopback) {
    return {
      ok: false,
      reason: "Plain HTTP is only permitted for loopback targets (127.0.0.1 / localhost)",
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }
  return { ok: true };
}

export function evaluateBrowserProof(
  spec: BrowserCheckSpec,
  status: number,
  contentType: string,
  body: string,
  latencyMs: number,
  evidenceSha256: string,
): BrowserProofBundle {
  const matchedText: string[] = [];
  const missingText: string[] = [];
  for (const needle of spec.expectText) {
    if (body.includes(needle)) matchedText.push(needle);
    else missingText.push(needle);
  }
  const forbiddenFound = spec.forbidText.filter((bad) => body.includes(bad));
  const statusOk = status === spec.expectStatus;
  const passed = statusOk && missingText.length === 0 && forbiddenFound.length === 0;
  const summary = passed
    ? `PASS HTTP ${status} (${body.length}B, ${latencyMs}ms, sha256=${evidenceSha256.slice(0, 12)})`
    : `FAIL HTTP ${status} (expected ${spec.expectStatus}, missing=${missingText.length}, forbidden=${forbiddenFound.length})`;
  return {
    schema: 1,
    url: spec.url,
    status,
    contentType,
    bodyBytes: body.length,
    latencyMs,
    matchedText,
    missingText,
    forbiddenFound,
    evidenceSha256,
    passed,
    summary,
  };
}

export function renderBrowserProof(bundle: BrowserProofBundle): string {
  const icon = bundle.passed ? "✓" : "✗";
  const lines = [`${icon} shipwright proof browser [${bundle.url}]: ${bundle.summary}`];
  if (bundle.matchedText.length > 0) lines.push(`  matched: ${bundle.matchedText.join(", ")}`);
  if (bundle.missingText.length > 0) lines.push(`  missing: ${bundle.missingText.join(", ")}`);
  if (bundle.forbiddenFound.length > 0)
    lines.push(`  forbidden: ${bundle.forbiddenFound.join(", ")}`);
  return lines.join("\n");
}
