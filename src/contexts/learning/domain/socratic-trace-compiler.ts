import { trimChars } from "../../../shared/kernel/text";

/**
 * Shipwright v8.0 Pillar 6a (`Socratic-SWE`, arXiv:2606.07412 / arXiv:2607.13091):
 * Socratic Execution-Trace Behavioral Rule & Micro-Regression Compiler (F1 pure domain).
 *
 * Mines CEGAR counterexample logs, PCC gate rejections, PR review critiques, and canary
 * regressions into deduplicated executable behavioral rules + replayable micro-regression
 * assertions ranked by severity and recurrence.
 */

export type TraceSource = "cegar" | "pcc" | "pr_review" | "canary";
export type TraceSeverity = "critical" | "high" | "medium";

export interface ExecutionFailureTrace {
  readonly traceId: string;
  readonly source: TraceSource;
  readonly category: string;
  readonly summary: string;
  readonly offendingPattern: string;
  readonly targetPath: string;
  readonly severity: TraceSeverity;
}

export interface BehavioralRule {
  readonly ruleId: string;
  readonly fingerprint: string;
  readonly category: string;
  readonly severity: TraceSeverity;
  readonly recurrenceCount: number;
  readonly priorityScore: number;
  readonly directive: string;
  readonly microRegressionAssertion: string;
  readonly sourceTraceIds: readonly string[];
  readonly affectedPaths: readonly string[];
}

export interface SocraticCompileReport {
  readonly schema: 1;
  readonly inputTraces: number;
  readonly uniqueRules: number;
  readonly deduplicatedCount: number;
  readonly rules: readonly BehavioralRule[];
}

const SEVERITY_RANK: Record<TraceSeverity, number> = {
  critical: 3,
  high: 2,
  medium: 1,
};

function normalizeToken(raw: string): string {
  return trimChars(
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_"),
    "_",
  ).slice(0, 64);
}

function traceFingerprint(trace: ExecutionFailureTrace): string {
  return `${normalizeToken(trace.category)}::${normalizeToken(trace.offendingPattern)}`;
}

function higherSeverity(a: TraceSeverity, b: TraceSeverity): TraceSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

function synthesizeAssertion(trace: ExecutionFailureTrace): string {
  const safePath = trace.targetPath.replace(/[^a-zA-Z0-9._/-]/g, "");
  const safePattern = trace.offendingPattern.replace(/[`"\\]/g, "").slice(0, 80);
  if (trace.source === "cegar") {
    return `assertZ3InvariantHolds("${safePath}", { forbidCounterexample: "${safePattern}" })`;
  }
  if (trace.source === "pcc") {
    return `assertPccGatePasses("${safePath}", { rejectPattern: "${safePattern}" })`;
  }
  if (trace.source === "canary") {
    return `assertCanarySloInvariant("${safePath}", { guard: "${safePattern}" })`;
  }
  return `assertReviewRegressionAbsent("${safePath}", { forbid: "${safePattern}" })`;
}

function buildRuleFromCluster(
  fingerprint: string,
  cluster: readonly ExecutionFailureTrace[],
  index: number,
): BehavioralRule {
  const head = cluster[0] as ExecutionFailureTrace;
  let maxSev: TraceSeverity = head.severity;
  const traceIds = new Set<string>();
  const paths = new Set<string>();
  for (const t of cluster) {
    maxSev = higherSeverity(maxSev, t.severity);
    traceIds.add(t.traceId);
    paths.add(t.targetPath);
  }
  const recurrenceCount = cluster.length;
  const priorityScore = SEVERITY_RANK[maxSev] * 30 + recurrenceCount * 15;
  return {
    ruleId: `SOC-${String(index + 1).padStart(3, "0")}`,
    fingerprint,
    category: head.category,
    severity: maxSev,
    recurrenceCount,
    priorityScore,
    directive: `NEVER repeat [${head.category}]: ${head.summary} (forbid pattern '${head.offendingPattern}')`,
    microRegressionAssertion: synthesizeAssertion(head),
    sourceTraceIds: [...traceIds],
    affectedPaths: [...paths],
  };
}

/** Compiles raw execution failure traces into ranked, deduplicated Socratic behavioral rules. */
export function compileTracesToBehavioralRules(
  traces: readonly ExecutionFailureTrace[],
): SocraticCompileReport {
  const clusters = new Map<string, ExecutionFailureTrace[]>();
  for (const trace of traces) {
    const fp = traceFingerprint(trace);
    const list = clusters.get(fp);
    if (list) list.push(trace);
    else clusters.set(fp, [trace]);
  }
  const unsorted: BehavioralRule[] = [];
  let idx = 0;
  for (const [fp, cluster] of clusters.entries()) {
    unsorted.push(buildRuleFromCluster(fp, cluster, idx++));
  }
  const rules = unsorted
    .toSorted(
      (a, b) => b.priorityScore - a.priorityScore || a.fingerprint.localeCompare(b.fingerprint),
    )
    .map((r, i) => ({ ...r, ruleId: `SOC-${String(i + 1).padStart(3, "0")}` }));
  return {
    schema: 1,
    inputTraces: traces.length,
    uniqueRules: rules.length,
    deduplicatedCount: traces.length - rules.length,
    rules,
  };
}

/** Renders compiled Socratic rules into a compact Markdown governance section for build prompts. */
export function renderSocraticRulesMarkdown(report: SocraticCompileReport): string {
  const lines = [
    `## Socratic Behavioral Rules (${report.uniqueRules} rules mined from ${report.inputTraces} traces)`,
  ];
  for (const r of report.rules) {
    lines.push(
      `- **${r.ruleId}** [${r.severity}, seen ${r.recurrenceCount}x, score ${r.priorityScore}]: ${r.directive}`,
    );
    lines.push(`  - Micro-regression: \`${r.microRegressionAssertion}\``);
  }
  return `${lines.join("\n")}\n`;
}
