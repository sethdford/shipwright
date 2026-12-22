import { describe, expect, test } from "bun:test";
import { parseLiveIacJsonSnapshot } from "./iac-plan-json";
import { auditIacManifest } from "./iac-policy-verifier";

describe("iac-plan-json (v17.0 Pillar 4 — Terraform show -json & kubectl snapshot parser)", () => {
  test("parses terraform show -json planned_values and detects hostile security groups", () => {
    const tfPlan = {
      format_version: "1.2",
      planned_values: {
        root_module: {
          resources: [
            {
              address: "aws_s3_bucket.logs",
              type: "aws_s3_bucket",
              values: { acl: "private", block_public_acls: true },
            },
            {
              address: "aws_security_group.pg",
              type: "aws_security_group",
              values: { ingress: [{ from_port: 5432, cidr_blocks: ["0.0.0.0/0"] }] },
            },
          ],
        },
      },
    };
    const resources = parseLiveIacJsonSnapshot(tfPlan);
    expect(resources.length).toBe(2);
    const audit = auditIacManifest(resources);
    expect(audit.safe).toBe(false);
    expect(audit.violations.some((v) => v.includes("5432"))).toBe(true);
  });

  test("parses kubectl get deployments -o json List snapshots", () => {
    const k8sList = {
      apiVersion: "v1",
      kind: "List",
      items: [
        {
          kind: "Deployment",
          metadata: { name: "checkout-api" },
          spec: {
            template: {
              spec: {
                securityContext: { runAsNonRoot: true, seccompProfile: { type: "RuntimeDefault" } },
                containers: [
                  {
                    name: "api",
                    securityContext: { privileged: false, readOnlyRootFilesystem: true },
                  },
                ],
              },
            },
          },
        },
      ],
    };
    const resources = parseLiveIacJsonSnapshot(k8sList);
    expect(resources.length).toBe(1);
    expect(auditIacManifest(resources).safe).toBe(true);
  });
});
