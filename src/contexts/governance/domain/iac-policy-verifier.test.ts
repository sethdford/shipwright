import { describe, expect, test } from "bun:test";
import {
  auditIacManifest,
  evaluateFinOpsSizing,
  type IacResource,
  parseZ3IacVerdict,
} from "./iac-policy-verifier";

describe("iac-policy-verifier (v16.0 Pack 3 — IaC Policy & Cloud FinOps)", () => {
  test("passes hardened Terraform and Kubernetes specs with zero violations", () => {
    const resources: readonly IacResource[] = [
      {
        id: "iam-reader",
        kind: "terraform_iam_policy",
        iamActions: ["s3:GetObject"],
        iamResources: ["arn:aws:s3:::prod-artifacts/*"],
      },
      {
        id: "s3-artifacts",
        kind: "terraform_s3_bucket",
        publicAccessBlocked: true,
        acl: "private",
      },
      {
        id: "sg-app",
        kind: "terraform_security_group",
        openCidrs: [{ cidr: "10.0.0.0/8", port: 5432 }],
      },
      {
        id: "deploy-api",
        kind: "k8s_workload",
        privileged: false,
        runAsNonRoot: true,
        readOnlyRootFilesystem: true,
        seccompRuntimeDefault: true,
      },
    ];
    const audit = auditIacManifest(resources);
    expect(audit.safe).toBe(true);
    expect(audit.violations).toEqual([]);
    expect(audit.smt2).toContain("(set-logic QF_LIA)");
  });

  test("catches IAM wildcard, public S3 bucket, open port 5432, and privileged pod", () => {
    const hostile: readonly IacResource[] = [
      { id: "iam-admin", kind: "terraform_iam_policy", iamActions: ["*"], iamResources: ["*"] },
      {
        id: "s3-leak",
        kind: "terraform_s3_bucket",
        publicAccessBlocked: false,
        acl: "public-read",
      },
      {
        id: "sg-db",
        kind: "terraform_security_group",
        openCidrs: [{ cidr: "0.0.0.0/0", port: 5432 }],
      },
      {
        id: "pod-root",
        kind: "k8s_workload",
        privileged: true,
        runAsNonRoot: false,
        readOnlyRootFilesystem: false,
        seccompRuntimeDefault: false,
      },
    ];
    const audit = auditIacManifest(hostile);
    expect(audit.safe).toBe(false);
    expect(audit.metrics.iamWildcardCount).toBe(1);
    expect(audit.metrics.publicBucketCount).toBe(1);
    expect(audit.metrics.openSensitivePortCount).toBe(1);
    expect(audit.metrics.privilegedPodCount).toBe(1);
    expect(audit.violations.length).toBeGreaterThanOrEqual(7);
  });

  test("evaluates FinOps right-sizing with p99 headroom and catches under-provisioning", () => {
    const good = evaluateFinOpsSizing({
      service: "checkout-api",
      p99CpuMilli: 600,
      p99MemMb: 512,
      currentCpuMilli: 2000,
      currentMemMb: 2048,
      proposedCpuMilli: 900,
      proposedMemMb: 768,
      currentMonthlyCostCents: 180_000,
      proposedMonthlyCostCents: 92_000,
      minHeadroomPct: 30,
      minReplicas: 3,
      proposedReplicas: 4,
    });
    expect(good.approved).toBe(true);
    expect(good.monthlySavingsCents).toBe(88_000);
    expect(good.cpuHeadroomPct).toBe(50);

    const bad = evaluateFinOpsSizing({
      service: "checkout-api",
      p99CpuMilli: 900,
      p99MemMb: 1024,
      currentCpuMilli: 2000,
      currentMemMb: 2048,
      proposedCpuMilli: 950,
      proposedMemMb: 1024,
      currentMonthlyCostCents: 180_000,
      proposedMonthlyCostCents: 190_000,
      minHeadroomPct: 30,
      minReplicas: 3,
      proposedReplicas: 2,
    });
    expect(bad.approved).toBe(false);
    expect(bad.violations.length).toBe(4);
    expect(parseZ3IacVerdict(0, "unsat\n", "").proved).toBe(true);
    expect(parseZ3IacVerdict(0, "sat\n", "").verdict).toBe("COUNTEREXAMPLE_SAT");
  });
});
