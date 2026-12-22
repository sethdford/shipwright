/**
 * Pillar 3 (v7.0): Spec-First "Review-by-Exception" Policy Engine (F1 pure domain).
 * Implements arXiv:2611.02285 & arXiv:2612.01434:
 * - Pure `implementation` diffs require ZERO human code review when the PCC kernel passes.
 * - Humans are paged ONLY by exception: when a diff alters a `specification`,
 *   `verification_kernel`, or `irreversible_side_effect` boundary.
 */

export type ChangePlane =
  "implementation" | "specification" | "verification_kernel" | "irreversible_side_effect";

export interface ClassifiedFile {
  readonly path: string;
  readonly plane: ChangePlane;
  readonly reason: string;
}

export interface ReviewByExceptionDecision {
  readonly schema: 1;
  readonly mode: "zero_human_review" | "human_exception_required";
  readonly zeroHumanReviewEligible: boolean;
  readonly totalFiles: number;
  readonly implementationFiles: number;
  readonly exceptionFiles: readonly ClassifiedFile[];
  readonly summary: string;
}

const VERIFICATION_KERNEL_PATTERNS: ReadonlyArray<{
  readonly re: RegExp;
  readonly reason: string;
}> = [
  { re: /^tools\/arch\//, reason: "architecture fitness gate" },
  { re: /^\.github\/workflows\//, reason: "CI/CD workflow control plane" },
  { re: /^config\/(?:policy|event-schema)\.json$/, reason: "governance policy contract" },
  {
    re: /(?:pcc-kernel|formal-prover|satisfix|patch-guard|spec-lock|review-by-exception)\.ts$/,
    reason: "formal verification kernel",
  },
];

const SPECIFICATION_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly reason: string }> = [
  { re: /\.spec\.(?:json|md|ya?ml)$/, reason: "formal module specification" },
  { re: /\.(?:smt2|rt|lean|dfy)$/, reason: "formal proof/contract specification" },
  { re: /^docs\/adr\//, reason: "architecture decision record" },
  { re: /^src\/shared\/kernel\//, reason: "shared kernel port contract" },
  {
    re: /^src\/contexts\/[^/]+\/(?:index|[^/]*ports)\.ts$/,
    reason: "bounded context public boundary",
  },
];

const IRREVERSIBLE_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly reason: string }> = [
  { re: /(?:^|\/)migrations?\//, reason: "database schema migration" },
  { re: /\/schema\.ts$/, reason: "persistent database schema" },
  { re: /(?:^|\/)(?:terraform|infra|iam|k8s)\//, reason: "infrastructure / IAM definition" },
  {
    re: /^(?:Dockerfile|SECURITY\.md|package\.json)$/,
    reason: "supply-chain / security root manifest",
  },
];

/** Classifies a single repository-relative path into its Review-by-Exception plane. */
export function classifyChangePath(rawPath: string): ClassifiedFile {
  const path = rawPath.replace(/^\.\//, "").trim();
  for (const p of VERIFICATION_KERNEL_PATTERNS) {
    if (p.re.test(path)) return { path, plane: "verification_kernel", reason: p.reason };
  }
  for (const p of SPECIFICATION_PATTERNS) {
    if (p.re.test(path)) return { path, plane: "specification", reason: p.reason };
  }
  for (const p of IRREVERSIBLE_PATTERNS) {
    if (p.re.test(path)) return { path, plane: "irreversible_side_effect", reason: p.reason };
  }
  return { path, plane: "implementation", reason: "synthesized implementation artifact" };
}

function summaryFor(
  eligible: boolean,
  implementationFiles: number,
  classified: ClassifiedFile[],
  exceptionFiles: ClassifiedFile[],
  planes: ChangePlane[],
) {
  if (eligible)
    return `Zero-human-review eligible: all ${implementationFiles} file(s) are pure implementation artifacts (auto-merge on green PCC kernel).`;
  if (classified.length === 0)
    return "No changed files supplied; refusing zero-human-review fail-closed.";
  return `Human exception required (${exceptionFiles.length}/${classified.length} file(s) touch: ${planes.join(", ")}).`;
}

/** Evaluates a changed file list for zero-human-review eligibility vs human exception. */
export function evaluateReviewByException(paths: readonly string[]): ReviewByExceptionDecision {
  const cleaned = [...new Set(paths.map((p) => p.trim()).filter(Boolean))];
  const classified = cleaned.map(classifyChangePath);
  const exceptionFiles = classified.filter((c) => c.plane !== "implementation");
  const implementationFiles = classified.length - exceptionFiles.length;
  const eligible = classified.length > 0 && exceptionFiles.length === 0;
  const planes = [...new Set(exceptionFiles.map((e) => e.plane))];
  const summary = summaryFor(eligible, implementationFiles, classified, exceptionFiles, planes);
  return {
    schema: 1,
    mode: eligible ? "zero_human_review" : "human_exception_required",
    zeroHumanReviewEligible: eligible,
    totalFiles: classified.length,
    implementationFiles,
    exceptionFiles,
    summary,
  };
}
