/**
 * Shipwright v16.1 (ADR-0041): Pure F1 Terraform HCL (.tf), Kubernetes YAML (.yaml/.yml),
 * and JSON IaC manifest parser feeding `auditIacManifest`.
 */
import { parseLiveIacJsonSnapshot } from "./iac-plan-json";
import type { IacResource } from "./iac-policy-verifier";

function iamPolicy(id: string, body: string): IacResource {
  const anyAction = /"?Action"?\s*[:=]\s*(?:"\*"|\[[^\]]*"\*"|\[[^\]]*":\*")/i.test(body);
  const anyResource = /"?Resource"?\s*[:=]\s*(?:"\*"|\[[^\]]*"\*")/i.test(body);
  return {
    id,
    kind: "terraform_iam_policy",
    iamActions: anyAction ? ["*"] : ["s3:GetObject"],
    iamResources: anyResource ? ["*"] : ["arn:aws:s3:::scoped/*"],
  };
}

function s3Bucket(id: string, body: string): IacResource {
  const publicAcl = /acl\s*=\s*"(public-read|public-read-write)"/i.test(body);
  return {
    id,
    kind: "terraform_s3_bucket",
    publicAccessBlocked: !publicAcl && !/block_public_acls\s*=\s*false/i.test(body),
    acl: publicAcl ? "public-read" : "private",
  };
}

function securityGroup(id: string, body: string): IacResource {
  const openWorld = /0\.0\.0\.0\/0|::\/0/.test(body);
  const ports = [...body.matchAll(/(?:from_port|to_port)\s*=\s*(\d+)/g)].map((p) => Number(p[1]));
  return {
    id,
    kind: "terraform_security_group",
    openCidrs: openWorld ? ports.map((port) => ({ cidr: "0.0.0.0/0", port })) : [],
  };
}

const TERRAFORM: ReadonlyMap<string, (id: string, body: string) => IacResource> = new Map([
  ["aws_iam_policy", iamPolicy],
  ["aws_iam_role_policy", iamPolicy],
  ["aws_s3_bucket", s3Bucket],
  ["aws_s3_bucket_acl", s3Bucket],
  ["aws_security_group", securityGroup],
]);

function parseTerraformHcl(content: string): readonly IacResource[] {
  const blockRe = /resource\s+"([^"]+)"\s+"([^"]+)"\s*\{([\s\S]*?)^\}/gm;
  return [...content.matchAll(blockRe)].flatMap(([, type = "", name = "unnamed", body = ""]) => {
    const parse = TERRAFORM.get(type);
    return parse ? [parse(`${type}.${name}`, body)] : [];
  });
}

function parseKubernetesYaml(content: string): readonly IacResource[] {
  const docs = content.split(/^---\s*$/m).filter((d) => d.trim().length > 0);
  const resources: IacResource[] = [];
  for (const doc of docs) {
    const kindMatch = /^kind:\s*(Deployment|StatefulSet|DaemonSet|Pod|Job|CronJob)\b/m.exec(doc);
    if (!kindMatch) continue;
    const nameMatch = /^[ \t]*name:\s*([A-Za-z0-9._-]+)/m.exec(doc);
    const id = `${kindMatch[1]?.toLowerCase() ?? "workload"}/${nameMatch?.[1] ?? "unnamed"}`;
    resources.push({
      id,
      kind: "k8s_workload",
      privileged: /privileged:\s*true\b/i.test(doc),
      runAsNonRoot: /runAsNonRoot:\s*true\b/i.test(doc),
      readOnlyRootFilesystem: /readOnlyRootFilesystem:\s*true\b/i.test(doc),
      seccompRuntimeDefault: /type:\s*RuntimeDefault\b/i.test(doc),
    });
  }
  return resources;
}

/** Parses Terraform HCL (.tf), Kubernetes YAML (.yaml/.yml), or JSON IaC resource arrays. */
export function parseIacManifestText(filePath: string, content: string): readonly IacResource[] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".json")) {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (Array.isArray(parsed)) return parsed as IacResource[];
      if (
        parsed &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { resources?: unknown }).resources)
      ) {
        return (parsed as { resources: IacResource[] }).resources;
      }
      const snapshot = parseLiveIacJsonSnapshot(parsed);
      if (snapshot.length > 0) return snapshot;
    } catch {
      return [];
    }
  }
  if (lower.endsWith(".tf") || lower.endsWith(".hcl")) return parseTerraformHcl(content);
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return parseKubernetesYaml(content);
  return [...parseTerraformHcl(content), ...parseKubernetesYaml(content)];
}
