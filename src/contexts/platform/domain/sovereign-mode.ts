/**
 * Moonshot 19 (ADR-0073): M4 Air-Gapped Sovereign Deployment Mode.
 *
 * Uses WHATWG `URL` parser with strict authority validation (rejecting userinfo `@`,
 * backslashes, non-http/https schemes, and invalid IPv4 octets > 255), pins offline
 * toolchain SHA-256 mirrors, and validates sneakernet proof bundles with JSON framing.
 */
import { byCodeUnit } from "../../../shared/kernel/order";
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface OfflineMirrorEntry {
  readonly artifact: string;
  readonly expectedSha256: string;
  readonly observedSha256: string;
}

export interface SovereignModeConfig {
  readonly deploymentMode: "M4-sovereign";
  readonly inferenceEndpoint: string;
  readonly configuredEgressUrls: readonly string[];
  readonly offlineMirrors: readonly OfflineMirrorEntry[];
  readonly hsmKeyId: string;
  readonly networkEgressDisabled: boolean;
}

export interface SneakernetProofBundle {
  readonly schema: "sovereign-sneakernet-bundle-v1";
  readonly generatedAtIso: string;
  readonly hsmKeyId: string;
  readonly mirrorManifestSha256: string;
  readonly receiptDigests: readonly string[];
  readonly bundleDigest: string;
}

export interface SovereignAuditVerdict {
  readonly schema: "sovereign-m4-verdict-v1";
  readonly compliant: boolean;
  readonly violations: readonly string[];
  readonly bundle: SneakernetProofBundle | null;
}

const SHA256_RE = /^[0-9a-f]{64}$/;

function parseStrictIpv4Octets(host: string): readonly number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isLocalOrPrivateHost(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes("\\")) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const octets = parseStrictIpv4Octets(host);
  if (octets) {
    const [a, b] = octets;
    return (
      a === 127 ||
      a === 10 ||
      (a === 192 && b === 168) ||
      (a === 172 && (b ?? 0) >= 16 && (b ?? 0) <= 31)
    );
  }
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(internal|local)$/.test(host);
}

function computeBundleDigest(b: Omit<SneakernetProofBundle, "bundleDigest">): string {
  return sha256Hex(
    JSON.stringify([
      b.schema,
      b.generatedAtIso,
      b.hsmKeyId,
      b.mirrorManifestSha256,
      [...b.receiptDigests].sort(byCodeUnit),
    ]),
  );
}

function validateSovereignInputs(
  cfg: SovereignModeConfig,
  nowIso: string,
  violations: string[],
): void {
  if (cfg.deploymentMode !== "M4-sovereign") violations.push("deploymentMode must be M4-sovereign");
  if (!cfg.networkEgressDisabled)
    violations.push("networkEgressDisabled must be true in M4 sovereign mode");
  if (!isLocalOrPrivateHost(cfg.inferenceEndpoint)) {
    violations.push(`Non-sovereign inferenceEndpoint rejected: ${cfg.inferenceEndpoint}`);
  }
  for (const url of cfg.configuredEgressUrls) {
    if (!isLocalOrPrivateHost(url)) violations.push(`External egress URL forbidden: ${url}`);
  }
  if (cfg.offlineMirrors.length === 0)
    violations.push("Offline toolchain mirror manifest cannot be empty");
  for (const m of cfg.offlineMirrors) {
    if (!SHA256_RE.test(m.expectedSha256) || m.expectedSha256 !== m.observedSha256) {
      violations.push(`Offline mirror digest mismatch for ${m.artifact}`);
    }
  }
  if (!cfg.hsmKeyId.trim()) violations.push("hsmKeyId is required for sovereign receipt sealing");
  if (!Number.isFinite(Date.parse(nowIso))) violations.push("Invalid nowIso timestamp");
}

export function verifySovereignM4Config(
  cfg: SovereignModeConfig,
  receiptDigests: readonly string[],
  nowIso: string,
): SovereignAuditVerdict {
  const violations: string[] = [];
  validateSovereignInputs(cfg, nowIso, violations);
  if (violations.length > 0) {
    return { schema: "sovereign-m4-verdict-v1", compliant: false, violations, bundle: null };
  }
  const mirrorManifestSha256 = sha256Hex(JSON.stringify(cfg.offlineMirrors));
  const body: Omit<SneakernetProofBundle, "bundleDigest"> = {
    schema: "sovereign-sneakernet-bundle-v1",
    generatedAtIso: nowIso,
    hsmKeyId: cfg.hsmKeyId,
    mirrorManifestSha256,
    receiptDigests: [...receiptDigests].sort(byCodeUnit),
  };
  return {
    schema: "sovereign-m4-verdict-v1",
    compliant: true,
    violations: [],
    bundle: { ...body, bundleDigest: computeBundleDigest(body) },
  };
}

export function verifySneakernetBundle(bundle: SneakernetProofBundle): boolean {
  if (bundle.schema !== "sovereign-sneakernet-bundle-v1") return false;
  if (!bundle.hsmKeyId.trim() || !Number.isFinite(Date.parse(bundle.generatedAtIso))) return false;
  if (!SHA256_RE.test(bundle.mirrorManifestSha256)) return false;
  const { bundleDigest, ...body } = bundle;
  return computeBundleDigest(body) === bundleDigest;
}
