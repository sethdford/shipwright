/**
 * Shipwright v16.0 Pack 3 (ADR-0041): Pure F1 Infrastructure-as-Code Policy Verifier
 * & Cloud FinOps Right-Sizing Z3 Prover.
 *
 * Inspects Terraform HCL/JSON resources and Kubernetes workload securityContext specs,
 * compiles Z3 QF_LIA safety obligations (zero IAM wildcards, zero public buckets, zero
 * open sensitive ports, zero privileged pods, non-root + read-only rootfs), and proves
 * Cloud FinOps right-sizing preserves p99 CPU/memory headroom while lowering cost.
 */

export type IacResourceKind =
  "terraform_iam_policy" | "terraform_s3_bucket" | "terraform_security_group" | "k8s_workload";

export interface IacResource {
  readonly id: string;
  readonly kind: IacResourceKind;
  readonly iamActions?: readonly string[];
  readonly iamResources?: readonly string[];
  readonly publicAccessBlocked?: boolean;
  readonly acl?: string;
  readonly openCidrs?: readonly { readonly cidr: string; readonly port: number }[];
  readonly privileged?: boolean;
  readonly runAsNonRoot?: boolean;
  readonly readOnlyRootFilesystem?: boolean;
  readonly seccompRuntimeDefault?: boolean;
}

export interface IacPolicyMetrics {
  readonly resourceCount: number;
  readonly iamWildcardCount: number;
  readonly publicBucketCount: number;
  readonly openSensitivePortCount: number;
  readonly privilegedPodCount: number;
  readonly nonRootViolations: number;
  readonly writableRootfsViolations: number;
  readonly missingSeccompViolations: number;
}

export interface IacPolicyAudit {
  readonly safe: boolean;
  readonly metrics: IacPolicyMetrics;
  readonly violations: readonly string[];
  readonly smt2: string;
}

export interface FinOpsSizingInput {
  readonly service: string;
  readonly p99CpuMilli: number;
  readonly p99MemMb: number;
  readonly currentCpuMilli: number;
  readonly currentMemMb: number;
  readonly proposedCpuMilli: number;
  readonly proposedMemMb: number;
  readonly currentMonthlyCostCents: number;
  readonly proposedMonthlyCostCents: number;
  readonly minHeadroomPct: number;
  readonly minReplicas: number;
  readonly proposedReplicas: number;
}

export interface FinOpsDecision {
  readonly service: string;
  readonly approved: boolean;
  readonly monthlySavingsCents: number;
  readonly cpuHeadroomPct: number;
  readonly memHeadroomPct: number;
  readonly violations: readonly string[];
  readonly smt2: string;
}

export interface Z3IacVerdict {
  readonly verdict: "PROVED_UNSAT" | "COUNTEREXAMPLE_SAT" | "ERROR";
  readonly proved: boolean;
  readonly detail: string;
}

const SENSITIVE_PORTS = new Set([22, 3306, 3389, 5432, 6379, 9200, 27017]);

function checkK8sWorkload(r: IacResource, m: Record<string, number>, out: string[]): void {
  if (r.privileged === true) {
    m.privilegedPodCount = (m.privilegedPodCount ?? 0) + 1;
    out.push(`Workload '${r.id}' enables privileged container execution.`);
  }
  if (r.runAsNonRoot !== true) {
    m.nonRootViolations = (m.nonRootViolations ?? 0) + 1;
    out.push(`Workload '${r.id}' missing runAsNonRoot=true.`);
  }
  if (r.readOnlyRootFilesystem !== true) {
    m.writableRootfsViolations = (m.writableRootfsViolations ?? 0) + 1;
    out.push(`Workload '${r.id}' missing readOnlyRootFilesystem=true.`);
  }
  if (r.seccompRuntimeDefault !== true) {
    m.missingSeccompViolations = (m.missingSeccompViolations ?? 0) + 1;
    out.push(`Workload '${r.id}' missing seccomp RuntimeDefault.`);
  }
}

function checkSingleResource(r: IacResource, m: Record<string, number>, out: string[]): void {
  if (r.kind === "terraform_iam_policy") {
    const acts = r.iamActions ?? [];
    const res = r.iamResources ?? [];
    if (acts.some((a) => a === "*" || a.endsWith(":*")) && res.includes("*")) {
      m.iamWildcardCount = (m.iamWildcardCount ?? 0) + 1;
      out.push(`IAM policy '${r.id}' grants wildcard action on '*'.`);
    }
  } else if (r.kind === "terraform_s3_bucket") {
    if (
      r.publicAccessBlocked !== true ||
      r.acl === "public-read" ||
      r.acl === "public-read-write"
    ) {
      m.publicBucketCount = (m.publicBucketCount ?? 0) + 1;
      out.push(`S3 bucket '${r.id}' allows public access.`);
    }
  } else if (r.kind === "terraform_security_group") {
    for (const rule of r.openCidrs ?? []) {
      if ((rule.cidr === "0.0.0.0/0" || rule.cidr === "::/0") && SENSITIVE_PORTS.has(rule.port)) {
        m.openSensitivePortCount = (m.openSensitivePortCount ?? 0) + 1;
        out.push(`Security group '${r.id}' exposes sensitive port ${rule.port} to ${rule.cidr}.`);
      }
    }
  } else if (r.kind === "k8s_workload") {
    checkK8sWorkload(r, m, out);
  }
}

/** Compiles IaC security metrics into a Z3 QF_LIA proof obligation (unsat => policy holds). */
export function compileIacPolicySmt(m: IacPolicyMetrics): string {
  return [
    "(set-logic QF_LIA)",
    "(declare-const iam_wildcards Int)",
    "(declare-const public_buckets Int)",
    "(declare-const open_ports Int)",
    "(declare-const priv_pods Int)",
    "(declare-const non_root_err Int)",
    "(declare-const ro_rootfs_err Int)",
    "(declare-const seccomp_err Int)",
    `(assert (= iam_wildcards ${Math.trunc(m.iamWildcardCount)}))`,
    `(assert (= public_buckets ${Math.trunc(m.publicBucketCount)}))`,
    `(assert (= open_ports ${Math.trunc(m.openSensitivePortCount)}))`,
    `(assert (= priv_pods ${Math.trunc(m.privilegedPodCount)}))`,
    `(assert (= non_root_err ${Math.trunc(m.nonRootViolations)}))`,
    `(assert (= ro_rootfs_err ${Math.trunc(m.writableRootfsViolations)}))`,
    `(assert (= seccomp_err ${Math.trunc(m.missingSeccompViolations)}))`,
    "(assert (not (and (= iam_wildcards 0) (= public_buckets 0) (= open_ports 0) (= priv_pods 0) (= non_root_err 0) (= ro_rootfs_err 0) (= seccomp_err 0))))",
    "(check-sat)",
    "(get-model)",
  ].join("\n");
}

/** Audits Terraform & Kubernetes IaC resources and emits a Z3 QF_LIA policy proof. */
export function auditIacManifest(resources: readonly IacResource[]): IacPolicyAudit {
  const counts: Record<string, number> = {
    iamWildcardCount: 0,
    publicBucketCount: 0,
    openSensitivePortCount: 0,
    privilegedPodCount: 0,
    nonRootViolations: 0,
    writableRootfsViolations: 0,
    missingSeccompViolations: 0,
  };
  const violations: string[] = [];
  for (const r of resources) checkSingleResource(r, counts, violations);
  const metrics: IacPolicyMetrics = {
    resourceCount: resources.length,
    iamWildcardCount: counts.iamWildcardCount ?? 0,
    publicBucketCount: counts.publicBucketCount ?? 0,
    openSensitivePortCount: counts.openSensitivePortCount ?? 0,
    privilegedPodCount: counts.privilegedPodCount ?? 0,
    nonRootViolations: counts.nonRootViolations ?? 0,
    writableRootfsViolations: counts.writableRootfsViolations ?? 0,
    missingSeccompViolations: counts.missingSeccompViolations ?? 0,
  };
  return {
    safe: violations.length === 0,
    metrics,
    violations,
    smt2: compileIacPolicySmt(metrics),
  };
}

/** Compiles Cloud FinOps right-sizing headroom & cost reduction bounds to Z3 QF_LIA. */
export function compileFinOpsSmt(input: FinOpsSizingInput): string {
  const minMult = Math.max(100, Math.trunc(100 + input.minHeadroomPct));
  return [
    "(set-logic QF_LIA)",
    "(declare-const p99_cpu Int)",
    "(declare-const p99_mem Int)",
    "(declare-const prop_cpu Int)",
    "(declare-const prop_mem Int)",
    "(declare-const cur_cost Int)",
    "(declare-const prop_cost Int)",
    "(declare-const min_rep Int)",
    "(declare-const prop_rep Int)",
    `(assert (= p99_cpu ${Math.trunc(input.p99CpuMilli)}))`,
    `(assert (= p99_mem ${Math.trunc(input.p99MemMb)}))`,
    `(assert (= prop_cpu ${Math.trunc(input.proposedCpuMilli)}))`,
    `(assert (= prop_mem ${Math.trunc(input.proposedMemMb)}))`,
    `(assert (= cur_cost ${Math.trunc(input.currentMonthlyCostCents)}))`,
    `(assert (= prop_cost ${Math.trunc(input.proposedMonthlyCostCents)}))`,
    `(assert (= min_rep ${Math.trunc(input.minReplicas)}))`,
    `(assert (= prop_rep ${Math.trunc(input.proposedReplicas)}))`,
    `(assert (not (and (>= (* prop_cpu 100) (* p99_cpu ${minMult})) (>= (* prop_mem 100) (* p99_mem ${minMult})) (<= prop_cost cur_cost) (>= prop_rep min_rep) (> p99_cpu 0) (> p99_mem 0))))`,
    "(check-sat)",
    "(get-model)",
  ].join("\n");
}

/** Evaluates a Cloud FinOps right-sizing proposal and builds its Z3 proof obligation. */
export function evaluateFinOpsSizing(input: FinOpsSizingInput): FinOpsDecision {
  const violations: string[] = [];
  const cpuHeadroomPct =
    input.p99CpuMilli > 0
      ? Math.round(((input.proposedCpuMilli - input.p99CpuMilli) / input.p99CpuMilli) * 100)
      : -100;
  const memHeadroomPct =
    input.p99MemMb > 0
      ? Math.round(((input.proposedMemMb - input.p99MemMb) / input.p99MemMb) * 100)
      : -100;
  if (cpuHeadroomPct < input.minHeadroomPct) {
    violations.push(`CPU headroom ${cpuHeadroomPct}% < required ${input.minHeadroomPct}%.`);
  }
  if (memHeadroomPct < input.minHeadroomPct) {
    violations.push(`Memory headroom ${memHeadroomPct}% < required ${input.minHeadroomPct}%.`);
  }
  if (input.proposedMonthlyCostCents > input.currentMonthlyCostCents) {
    violations.push("Proposed FinOps change increases monthly cloud spend.");
  }
  if (input.proposedReplicas < input.minReplicas) {
    violations.push(
      `Proposed replicas ${input.proposedReplicas} < minReplicas ${input.minReplicas}.`,
    );
  }
  return {
    service: input.service,
    approved: violations.length === 0,
    monthlySavingsCents: input.currentMonthlyCostCents - input.proposedMonthlyCostCents,
    cpuHeadroomPct,
    memHeadroomPct,
    violations,
    smt2: compileFinOpsSmt(input),
  };
}

/** Parses Z3 solver output fail-closed for IaC & FinOps obligations. */
export function parseZ3IacVerdict(exitCode: number, stdout: string, stderr: string): Z3IacVerdict {
  const first = stdout.trim().split(/\r?\n/)[0]?.trim().toLowerCase() ?? "";
  if (exitCode === 0 && first === "unsat") {
    return { verdict: "PROVED_UNSAT", proved: true, detail: "Z3 proved IaC/FinOps policy unsat." };
  }
  if (first === "sat") {
    return {
      verdict: "COUNTEREXAMPLE_SAT",
      proved: false,
      detail: stdout.trim().slice(0, 240) || "Z3 found policy violation counterexample.",
    };
  }
  return {
    verdict: "ERROR",
    proved: false,
    detail: (stderr || stdout || `z3 exited ${exitCode}`).trim().slice(0, 200),
  };
}
