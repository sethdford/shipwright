/** Pure SLSA/in-toto ProofAttestation & 3-tier Trust Auto-Merge Policy (F1 — no I/O). */
import { byCodeUnit } from "../../../shared/kernel/order";
import { autoMergeAllowed } from "../../../shared/kernel/verified-core";
import type { ProofReceipt } from "./proof-receipt";

export type TrustTier = 0 | 1 | 2;
export type TrustPolicy = "auto_merge_eligible" | "spec_receipt_signoff" | "full_human_review";

export interface TrustEvaluationInput {
  readonly filesChanged: readonly string[];
  readonly linesChanged: number;
  readonly receipt?: ProofReceipt;
  readonly signed?: boolean;
  readonly redteamPassed?: boolean;
}

export interface TrustEvaluation {
  readonly tier: TrustTier;
  readonly policy: TrustPolicy;
  readonly autoMergeAllowed: boolean;
  readonly requiredApprovals: number;
  readonly highRiskPaths: readonly string[];
  readonly reasons: readonly string[];
}

export interface ProofAttestationStatement {
  readonly _type: "https://in-toto.io/Statement/v1";
  readonly predicateType: "https://shipwright.dev/attestation/proof-receipt/v1";
  readonly subject: readonly {
    readonly name: string;
    readonly digest: { readonly sha256: string };
  }[];
  readonly predicate: {
    readonly receipt: ProofReceipt;
    readonly trust: TrustEvaluation;
    readonly attestedAt: string;
  };
}

export interface AttestationSignature {
  readonly keyid: string;
  readonly alg: "ed25519" | "hmac-sha256";
  readonly sig: string;
}

export interface SignedProofEnvelope {
  readonly payloadType: "application/vnd.in-toto+json";
  readonly payload: string;
  readonly signatures: readonly AttestationSignature[];
}

export type TrustAction =
  | {
      readonly kind: "evaluate";
      readonly baseRef: string;
      readonly receiptPath?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "sign";
      readonly receiptPath: string;
      readonly outPath?: string;
      readonly keyId: string;
      readonly sigstore?: boolean;
      readonly oidcIssuer?: string;
      readonly oidcSubject?: string;
      readonly fulcioUrl?: string;
      readonly rekorUrl?: string;
    }
  | {
      readonly kind: "verify";
      readonly envelopePath: string;
      readonly json: boolean;
      readonly expectedIssuer?: string;
      readonly expectedSubject?: string;
    }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly sub: string };

const HIGH_RISK_RE =
  /(?:^|\/)(?:\.github\/workflows\/|\.claude\/hooks\/|tools\/arch\/|auth|security|crypto|billing|payment|migrations?\/|schema|patch-handoff\.sh|untrusted\.sh)/i;

const DOC_OR_TEST_RE =
  /(?:^docs\/|\.md$|\.test\.[a-z]+$|\.spec\.[a-z]+$|_test\.[a-z]+$|-test\.sh$)/i;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort(byCodeUnit);
  const fields = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",");
  return `{${fields}}`;
}

export function encodePayloadBase64(statement: ProofAttestationStatement): string {
  const utf8 = new TextEncoder().encode(canonicalJson(statement));
  let bin = "";
  for (const b of utf8) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decodePayloadBase64(payload: string): ProofAttestationStatement | null {
  try {
    const bin = atob(payload);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as ProofAttestationStatement;
    return parsed?._type === "https://in-toto.io/Statement/v1" ? parsed : null;
  } catch {
    return null;
  }
}

function collectTier2Blockers(
  input: TrustEvaluationInput,
  highRiskPaths: readonly string[],
): string[] {
  const reasons: string[] = [];
  if (highRiskPaths.length > 0) {
    reasons.push(`high-risk path(s) modified: ${highRiskPaths.slice(0, 3).join(", ")}`);
  }
  if (input.linesChanged > 600) reasons.push(`large diff (${input.linesChanged} lines > 600)`);
  if (input.filesChanged.length > 20)
    reasons.push(`wide blast radius (${input.filesChanged.length} files > 20)`);
  if (input.redteamPassed === false) reasons.push("exploit-gated redteam check failed");
  const r = input.receipt;
  if (r && !r.verification.testsPassed) reasons.push("verification tests failed");
  if (r && !r.verification.diffAuditPassed) reasons.push("diff integrity audit failed");
  if (r?.verification.appProofStatus === "fail") reasons.push("live app proof failed");
  if (r?.mergeRisk?.verdict === "block") reasons.push("merge risk model blocked PR");
  return reasons;
}

function collectTier1Reasons(input: TrustEvaluationInput): string[] {
  const reasons: string[] = [];
  if (input.linesChanged > 150) reasons.push(`medium diff (${input.linesChanged} lines > 150)`);
  if (input.filesChanged.length > 6)
    reasons.push(`multi-file change (${input.filesChanged.length} files > 6)`);
  const r = input.receipt;
  if (!r) {
    reasons.push("no ProofReceipt supplied");
    return reasons;
  }
  const old = r.verification.oldFailures?.length ?? 0;
  if (old > 0) reasons.push(`${old} test(s) that already failed on the base branch still fail`);
  if (!r.verification.reviewApproved) reasons.push("independent review not yet approved");
  if (!isDocOrTestOnly(input.filesChanged)) {
    if (!r.mutation) reasons.push("diff-scoped mutation score missing for code change");
    else if (r.mutation.scorePct < 80) {
      reasons.push(`mutation kill score ${r.mutation.scorePct}% < 80% auto-merge bar`);
    }
  }
  if (input.signed === false) reasons.push("ProofReceipt is not cryptographically signed");
  return reasons;
}

export const isDocOrTest = (path: string): boolean => DOC_OR_TEST_RE.test(path);

const isDocOrTestOnly = (files: readonly string[]) => files.length > 0 && files.every(isDocOrTest);

const highRiskOf = (files: readonly string[]) => files.filter((p) => HIGH_RISK_RE.test(p));

/** What the proved rule is asked, by the names of its parameters: enough to ask it again later. */
export function mergeFacts(input: TrustEvaluationInput) {
  const { receipt: r, filesChanged } = input;
  return {
    highRiskFiles: highRiskOf(filesChanged).length,
    linesChanged: input.linesChanged,
    filesChanged: filesChanged.length,
    redteamFailed: input.redteamPassed === false,
    hasReceipt: Boolean(r),
    testsPassed: r?.verification.testsPassed === true && !r.verification.oldFailures?.length,
    auditPassed: r?.verification.diffAuditPassed === true,
    appProofFailed: r?.verification.appProofStatus === "fail",
    mergeRiskBlocked: r?.mergeRisk?.verdict === "block",
    reviewApproved: r?.verification.reviewApproved === true,
    mutationOk: isDocOrTestOnly(filesChanged) || (r?.mutation?.scorePct ?? 0) >= 80,
    unsigned: input.signed === false,
  };
}
export type MergeFacts = ReturnType<typeof mergeFacts>;

/** The proved rule decides (ADR-0046); the reason lists only explain a "no". */
export function mayAutoMerge(f: MergeFacts): boolean {
  return autoMergeAllowed(
    ...([f.highRiskFiles, f.linesChanged, f.filesChanged, f.redteamFailed, f.hasReceipt] as const),
    ...([f.testsPassed, f.auditPassed, f.appProofFailed, f.mergeRiskBlocked] as const),
    ...([f.reviewApproved, f.mutationOk, f.unsigned] as const),
  );
}

export function evaluateTrustTier(input: TrustEvaluationInput): TrustEvaluation {
  const highRiskPaths = highRiskOf(input.filesChanged);
  const tier2 = collectTier2Blockers(input, highRiskPaths);
  if (tier2.length > 0) {
    return {
      tier: 2,
      policy: "full_human_review",
      autoMergeAllowed: false,
      requiredApprovals: 2,
      highRiskPaths,
      reasons: tier2,
    };
  }
  const tier1 = collectTier1Reasons(input);
  if (!mayAutoMerge(mergeFacts(input))) {
    return {
      tier: 1,
      policy: "spec_receipt_signoff",
      autoMergeAllowed: false,
      requiredApprovals: 1,
      highRiskPaths,
      reasons: tier1.length > 0 ? tier1 : ["evidence is incomplete or not a number"],
    };
  }
  return {
    tier: 0,
    policy: "auto_merge_eligible",
    autoMergeAllowed: true,
    requiredApprovals: 0,
    highRiskPaths: [],
    reasons: ["low blast radius, green tests/audit/review, and >=80% mutation kill score"],
  };
}

function parseSignAction(
  rest: readonly string[],
  flag: (n: string) => string | undefined,
): TrustAction {
  const sigstore = rest.includes("--sigstore");
  const oidcIssuer = flag("--oidc-issuer");
  const oidcSubject = flag("--oidc-subject");
  const fulcioUrl = flag("--fulcio-url");
  const rekorUrl = flag("--rekor-url");
  return {
    kind: "sign",
    receiptPath: flag("--receipt") ?? rest.find((a) => !a.startsWith("-")) ?? "",
    outPath: flag("--out"),
    keyId: flag("--key-id") ?? "shipwright-local",
    ...(sigstore ? { sigstore } : {}),
    ...(oidcIssuer ? { oidcIssuer } : {}),
    ...(oidcSubject ? { oidcSubject } : {}),
    ...(fulcioUrl ? { fulcioUrl } : {}),
    ...(rekorUrl ? { rekorUrl } : {}),
  };
}

export function parseTrustArgs(args: readonly string[]): TrustAction {
  const [sub = "help", ...rest] = args;
  const isHelp = sub === "help" || sub === "--help" || sub === "-h";
  if (isHelp || rest.includes("--help") || rest.includes("-h")) return { kind: "help" };
  const json = rest.includes("--json");
  const flag = (n: string) => (rest.indexOf(n) >= 0 ? rest[rest.indexOf(n) + 1] : undefined);
  if (sub === "evaluate" || sub === "gate") {
    return {
      kind: "evaluate",
      baseRef: flag("--base") ?? "main",
      receiptPath: flag("--receipt"),
      json,
    };
  }
  if (sub === "sign") return parseSignAction(rest, flag);
  if (sub === "verify") {
    const expectedIssuer = flag("--expected-issuer");
    const expectedSubject = flag("--expected-subject");
    return {
      kind: "verify",
      envelopePath: flag("--envelope") ?? rest.find((a) => !a.startsWith("-")) ?? "",
      json,
      ...(expectedIssuer ? { expectedIssuer } : {}),
      ...(expectedSubject ? { expectedSubject } : {}),
    };
  }
  return { kind: "unknown", sub };
}

export function renderTrustHelp(): string {
  return [
    "shipwright trust — Signed ProofReceipt attestations & 3-tier auto-merge policy",
    "",
    "USAGE",
    "  shipwright trust evaluate|gate [--base main] [--receipt <path>] [--json]",
    "  shipwright trust sign <receipt.json> [--out <attestation.json>] [--key-id <id>] [--sigstore]",
    "    With --sigstore: [--oidc-issuer URL] [--oidc-subject ID] [--fulcio-url URL] [--rekor-url URL]",
    "    The receipt can also be given as --receipt <path>, and below the attestation as --envelope <path>.",
    "  shipwright trust verify <attestation.json> [--expected-issuer URL] [--expected-subject RE] [--json]",
    "",
    "TIERS",
    "  Tier 0 (auto_merge_eligible)   <=150 lines, <=6 files, 0 high-risk paths, >=80% mutation kill",
    "  Tier 1 (spec_receipt_signoff)  Medium blast radius or missing mutation/signature — owner spec sign-off",
    "  Tier 2 (full_human_review)     High-risk path, >600 lines, failed proof/audit/redteam — 2 approvals",
  ].join("\n");
}
