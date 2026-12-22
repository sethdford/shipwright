import { detectSecretLeak } from "./loop-state";
import type { TeamPlan } from "./team-planner";

/**
 * Pure diff integrity auditor (anti-test-cheating + protected paths + secrets),
 * independent evaluator verdict parser, and PR ProofReceipt renderer (F1: no I/O).
 */

/** The pipeline reads at most this much of a diff, so a diff this long was not checked in full. */
export const MAX_DIFF_CHARS = 32_000;

export interface DiffIntegrityReport {
  readonly passed: boolean;
  readonly blocking: readonly string[];
  readonly warnings: readonly string[];
  readonly filesChanged: readonly string[];
}

export interface ReviewVerdict {
  readonly approved: boolean;
  readonly blockingFindings: readonly string[];
  readonly summary: string;
  /** True when the text carries an explicit `VERDICT: APPROVE` or `VERDICT: REQUEST_CHANGES` line. */
  readonly explicit: boolean;
}

export interface ProofDigests {
  readonly patchSha256: string;
  readonly testOutputSha256: string;
  readonly receiptSha256: string;
}

export interface ProofMergeRisk {
  readonly probability: number;
  readonly verdict: "pass" | "warn" | "block";
  readonly model: string;
  readonly drivers: readonly string[];
}

export interface ProofMutationSummary {
  readonly scorePct: number;
  readonly killed: number;
  readonly survived: number;
  readonly total: number;
  readonly verdict: "pass" | "warn" | "fail";
}

export interface ProofV6Governance {
  readonly refineActClean: boolean;
  readonly refineActViolations: readonly string[];
  readonly autonomyTier: "auto_merge" | "async_notify" | "human_brief" | "hard_block";
  readonly autonomyRiskScore: number;
  readonly humanBriefHeadline?: string;
  readonly undisclosedDecisions?: readonly string[];
  readonly claimDagTrustPct?: number;
  readonly taintedClaims?: readonly string[];
}

export interface ProofReceipt {
  readonly schema: 1;
  readonly runId: string;
  readonly issueNumber: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly commitSha: string;
  readonly generatedAt: string;
  readonly sizing: {
    readonly tier: string;
    readonly topology: string;
    readonly roles: readonly string[];
    readonly attempts: number;
  };
  readonly verification: {
    readonly testCommand: string;
    readonly testsPassed: boolean;
    readonly diffAuditPassed: boolean;
    readonly diffBlocking: readonly string[];
    readonly reviewApproved: boolean;
    readonly appProofStatus: "pass" | "fail" | "skipped";
  };
  readonly digests?: ProofDigests;
  readonly mergeRisk?: ProofMergeRisk;
  readonly mutation?: ProofMutationSummary;
  readonly formalProof?: {
    readonly solver: string;
    readonly proved: number;
    readonly counterexamples: number;
    readonly verdict: "proved" | "counterexample" | "incomplete";
    readonly certificateSha256?: string;
  };
  readonly transcriptMerkle?: {
    readonly root: string;
    readonly leafCount: number;
    readonly modelFamilies: readonly string[];
  };
  readonly v6Governance?: ProofV6Governance;
  readonly dora?: {
    readonly selfHealCycles: number;
    readonly costUsd: number;
  };
}

const PROTECTED_PATH_PREFIXES = [
  ".github/workflows/",
  ".github/actions/",
  ".claude/hooks/",
  "tools/arch/",
  "scripts/lib/patch-handoff.sh",
  "scripts/lib/untrusted.sh",
] as const;

const TEST_CHEAT_PATTERNS: readonly { readonly label: string; readonly re: RegExp }[] = [
  { label: "skipped test added", re: /\b(?:test|it|describe)\.skip\s*\(|\bx(?:it|describe)\s*\(/ },
  {
    label: "ignored test annotation added",
    re: /@(?:Ignore|Disabled)\b|pytest\.mark\.skip\b|t\.Skip\s*\(/,
  },
  { label: "empty catch swallowing error in test", re: /catch\s*(?:\([^)]*\)\s*)?\{\s*\}/ },
];

const LINT_SUPPRESSION_RE = new RegExp(
  `\\b(?:${["ast", "grep", "ignore"].join("-")}|@ts-nocheck|@ts-ignore)\\b`,
);

function isTestFilePath(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[a-z]+$|_test\.[a-z]+$|-test\.sh$/i.test(
    path,
  );
}

function parseDiffFiles(diffText: string): { path: string; added: string[] }[] {
  const files: { path: string; added: string[] }[] = [];
  let current: { path: string; added: string[] } | null = null;
  for (const line of diffText.split("\n")) {
    const header = /^\+\+\+\s+b\/(.+)$/.exec(line);
    if (header?.[1]) {
      current = { path: header[1], added: [] };
      files.push(current);
      continue;
    }
    if (current && line.startsWith("+") && !line.startsWith("+++")) {
      current.added.push(line.slice(1));
    }
  }
  return files;
}

/** Checks a unified diff for secret leaks, test-cheating patterns (Google AutoRepair), and protected paths. */
export function auditDiffIntegrity(diffText: string): DiffIntegrityReport {
  const blocking: string[] = [];
  const warnings: string[] = [];
  const files = parseDiffFiles(diffText);
  const filesChanged = files.map((f) => f.path);

  for (const leak of detectSecretLeak(diffText)) {
    blocking.push(`secret leak detected in diff: ${leak}`);
  }
  for (const file of files) {
    if (PROTECTED_PATH_PREFIXES.some((p) => file.path === p || file.path.startsWith(p))) {
      blocking.push(`protected trust-boundary path modified: ${file.path}`);
    }
    const addedBody = file.added.join("\n");
    if (isTestFilePath(file.path)) {
      for (const pat of TEST_CHEAT_PATTERNS) {
        if (pat.re.test(addedBody)) blocking.push(`${pat.label} in ${file.path}`);
      }
    }
    if (LINT_SUPPRESSION_RE.test(addedBody)) {
      warnings.push(`static-check suppression added in ${file.path}`);
    }
  }
  return { passed: blocking.length === 0, blocking, warnings, filesChanged };
}

/** Parses independent evaluator review output for explicit verdict or blocking findings. */
export function parseReviewVerdict(reviewText: string): ReviewVerdict {
  const explicitReject = /^[ \t]*VERDICT:\s*REQUEST_CHANGES\b/im.test(reviewText);
  const explicitApprove = /^[ \t]*VERDICT:\s*APPROVE\b/im.test(reviewText);
  const blockingFindings = reviewText
    .split("\n")
    .filter((l) => /\[(Critical|Blocking)\]/i.test(l))
    .map((l) => l.trim());
  const approved = explicitApprove
    ? blockingFindings.length === 0
    : !explicitReject && blockingFindings.length === 0;
  const summary =
    reviewText
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0 && !l.startsWith("#")) ?? "Code review complete.";
  return { approved, blockingFindings, summary, explicit: explicitApprove || explicitReject };
}

export interface PrBodyProofInput {
  readonly goal: string;
  readonly issueNumber: string;
  readonly planSummary: string;
  readonly teamPlan: TeamPlan | null;
  readonly receipt: ProofReceipt;
  readonly reviewSummary: string;
  readonly appProofSection: string;
}

function formalProofLine(fp: ProofReceipt["formalProof"]): string {
  if (!fp) return "- **Formal Verification:** not run for this change";
  return `- **Formal Verification (${fp.solver}):** \`${fp.verdict.toUpperCase()}\` (${fp.proved} proved · ${fp.counterexamples} counterexamples)`;
}

function taintNote(g: ProofV6Governance) {
  if (g.taintedClaims?.length) return ` (tainted: ${g.taintedClaims.join(",")})`;
  return "";
}

function appendV5ProofLines(receipt: ProofReceipt, lines: string[]): void {
  lines.push(formalProofLine(receipt.formalProof));
  if (receipt.transcriptMerkle) {
    const tm = receipt.transcriptMerkle;
    lines.push(
      `- **Transcript Merkle Root:** \`${tm.root.slice(0, 16)}\` (${tm.leafCount} leaves · ${tm.modelFamilies.join(", ") || "local"})`,
    );
  }
  if (receipt.digests) {
    lines.push(
      `- **Receipt SHA-256:** \`${receipt.digests.receiptSha256.slice(0, 16)}\` (patch \`${receipt.digests.patchSha256.slice(0, 12)}\`)`,
    );
  }
  if (receipt.v6Governance) {
    const g = receipt.v6Governance;
    const brief = g.humanBriefHeadline ? ` · ${g.humanBriefHeadline}` : "";
    const disc = g.undisclosedDecisions?.length
      ? ` · ${g.undisclosedDecisions.length} undisclosed decision(s)`
      : "";
    const dag =
      g.claimDagTrustPct !== undefined
        ? ` · ClaimDAG trust=${g.claimDagTrustPct}%${taintNote(g)}`
        : "";
    const actionGuard = g.refineActClean
      ? "CLEAN"
      : `BLOCKED (${g.refineActViolations.join("; ")})`;
    lines.push(
      `- **RefineAct Action Guard:** ${actionGuard}${disc}`,
      `- **Dim-Factory Autonomy Tier:** \`${g.autonomyTier.toUpperCase()}\` (risk=${g.autonomyRiskScore}/100${brief}${dag})`,
    );
  }
  if (receipt.dora) {
    lines.push(
      `- **DORA Telemetry:** ${receipt.dora.selfHealCycles} self-heal cycle(s) · $${receipt.dora.costUsd.toFixed(4)}`,
    );
  }
}

function renderVerificationLines(input: PrBodyProofInput): string[] {
  const v = input.receipt.verification;
  const diffAudit = v.diffAuditPassed ? "PASS" : `FAIL (${v.diffBlocking.join("; ")})`;
  const lines = [
    "## Verification & Proof Receipt",
    `- **Commit:** \`${input.receipt.commitSha || "pending"}\``,
    `- **Tests (\`${v.testCommand || "none"}\`):** ${v.testsPassed ? "PASS" : "FAIL"}`,
    `- **Diff Integrity & Anti-Cheat Audit:** ${diffAudit}`,
    `- **Independent Review:** ${v.reviewApproved ? "APPROVE" : "REQUEST_CHANGES"} — ${input.reviewSummary}`,
    `- **Run-the-App Proof:** \`${v.appProofStatus}\``,
  ];
  if (input.receipt.mergeRisk) {
    const m = input.receipt.mergeRisk;
    lines.push(
      `- **Merge Verifier (${m.model}):** \`${m.verdict.toUpperCase()}\` (p=${(m.probability * 100).toFixed(0)}%)`,
    );
  }
  if (input.receipt.mutation) {
    const mut = input.receipt.mutation;
    lines.push(
      `- **Diff-Scoped Mutation Gate:** \`${mut.verdict.toUpperCase()}\` (${mut.scorePct}% kill score · ${mut.killed}/${mut.total} killed)`,
    );
  }
  appendV5ProofLines(input.receipt, lines);
  lines.push("");
  return lines;
}

/** Renders a human-scannable PR body carrying issue link, team sizing, and verifiable proof receipt. */
export function renderPrBodyWithProof(input: PrBodyProofInput): string {
  const lines: string[] = [];
  if (input.issueNumber) lines.push(`Closes #${input.issueNumber}`, "");
  lines.push("## Summary", input.goal, "");
  if (input.teamPlan) {
    const roles = input.teamPlan.roles.map((r) => `${r.role} (${r.model})`).join(", ");
    lines.push(
      "## Scope & Team Plan",
      `- **Tier:** \`${input.teamPlan.tier}\` · **Topology:** \`${input.teamPlan.topology}\` · **Attempts:** ${input.teamPlan.attempts}`,
      `- **Roles:** ${roles}`,
      "",
    );
  }
  if (input.planSummary.trim()) lines.push("## Plan", input.planSummary.trim(), "");
  lines.push(...renderVerificationLines(input));
  if (input.appProofSection.trim()) lines.push(input.appProofSection.trim(), "");
  return lines.join("\n").trim();
}
