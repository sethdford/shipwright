import { describe, expect, test } from "bun:test";
import { parseIacManifestText } from "./iac-parsers";
import { auditIacManifest } from "./iac-policy-verifier";

describe("iac-parsers (v16.1 real Terraform HCL & Kubernetes YAML parsing)", () => {
  test("parses hardened and hostile Terraform HCL (.tf) blocks", () => {
    const safeTf = `
resource "aws_s3_bucket" "artifacts" {
  acl = "private"
}
resource "aws_iam_policy" "reader" {
  policy = jsonencode({ Statement = [{ Action = "s3:GetObject", Resource = "arn:aws:s3:::prod/*" }] })
}
`;
    const safeAudit = auditIacManifest(parseIacManifestText("main.tf", safeTf));
    expect(safeAudit.metrics.resourceCount).toBe(2);
    expect(safeAudit.safe).toBe(true);

    const badTf = `
resource "aws_iam_policy" "admin" {
  policy = jsonencode({ Statement = [{ Action = "*", Resource = "*" }] })
}
resource "aws_s3_bucket" "leak" {
  acl = "public-read"
}
resource "aws_security_group" "db" {
  ingress {
    from_port = 5432
    cidr_blocks = ["0.0.0.0/0"]
  }
}
`;
    const badAudit = auditIacManifest(parseIacManifestText("bad.tf", badTf));
    expect(badAudit.safe).toBe(false);
    expect(badAudit.metrics.iamWildcardCount).toBe(1);
    expect(badAudit.metrics.publicBucketCount).toBe(1);
    expect(badAudit.metrics.openSensitivePortCount).toBe(1);
  });

  test("parses hardened and privileged Kubernetes Deployment YAML", () => {
    const safeYaml = `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: checkout-api
spec:
  template:
    spec:
      securityContext:
        runAsNonRoot: true
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: app
          securityContext:
            privileged: false
            readOnlyRootFilesystem: true
`;
    expect(auditIacManifest(parseIacManifestText("deploy.yaml", safeYaml)).safe).toBe(true);

    const badYaml = `
apiVersion: apps/v1
kind: Pod
metadata:
  name: root-pod
spec:
  containers:
    - name: app
      securityContext:
        privileged: true
`;
    const bad = auditIacManifest(parseIacManifestText("bad.yaml", badYaml));
    expect(bad.safe).toBe(false);
    expect(bad.metrics.privilegedPodCount).toBe(1);
  });
});
