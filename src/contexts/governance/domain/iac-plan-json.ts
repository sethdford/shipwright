/**
 * Shipwright v17.0 Pillar 4 (ADR-0042): Pure F1 Terraform `show -json` plan &
 * Kubernetes `kubectl get -o json` live snapshot parser feeding `auditIacManifest`.
 */
import type { IacResource } from "./iac-policy-verifier";

interface TfPlanResource {
  readonly address?: string;
  readonly type?: string;
  readonly values?: Record<string, unknown>;
}

function parseTfIamPolicy(id: string, vals: Record<string, unknown>): IacResource {
  const raw = typeof vals.policy === "string" ? vals.policy : JSON.stringify(vals);
  const wildAct = /"Action"\s*:\s*(?:"\*"|\[[^\]]*"\*"|\[[^\]]*":\*")/i.test(raw);
  const wildRes = /"Resource"\s*:\s*(?:"\*"|\[[^\]]*"\*")/i.test(raw);
  return {
    id,
    kind: "terraform_iam_policy",
    iamActions: wildAct ? ["*"] : ["s3:GetObject"],
    iamResources: wildRes ? ["*"] : ["arn:aws:s3:::scoped/*"],
  };
}

function parseTfSecurityGroup(id: string, vals: Record<string, unknown>): IacResource {
  const ingress = Array.isArray(vals.ingress)
    ? (vals.ingress as ReadonlyArray<Record<string, unknown>>)
    : [];
  const openCidrs: { cidr: string; port: number }[] = [];
  for (const rule of ingress) {
    const cidrs = Array.isArray(rule.cidr_blocks) ? (rule.cidr_blocks as string[]) : [];
    const port = typeof rule.from_port === "number" ? rule.from_port : 0;
    for (const cidr of cidrs) {
      if (cidr === "0.0.0.0/0" || cidr === "::/0") openCidrs.push({ cidr, port });
    }
  }
  return { id, kind: "terraform_security_group", openCidrs };
}

function mapTfPlanResource(res: TfPlanResource): IacResource | null {
  const type = res.type ?? "";
  const id = res.address ?? type;
  const vals = res.values ?? {};
  if (type === "aws_iam_policy" || type === "aws_iam_role_policy") {
    return parseTfIamPolicy(id, vals);
  }
  if (type === "aws_s3_bucket" || type === "aws_s3_bucket_public_access_block") {
    const acl = typeof vals.acl === "string" ? vals.acl : "private";
    const pubAcl = acl === "public-read" || acl === "public-read-write";
    const blocked = !pubAcl && vals.block_public_acls !== false;
    return { id, kind: "terraform_s3_bucket", publicAccessBlocked: blocked, acl };
  }
  if (type === "aws_security_group") return parseTfSecurityGroup(id, vals);
  return null;
}

function extractTfResources(root: Record<string, unknown>): readonly TfPlanResource[] {
  const pv = root.planned_values as { root_module?: { resources?: TfPlanResource[] } } | undefined;
  const fromPlanned = Array.isArray(pv?.root_module?.resources) ? pv.root_module.resources : [];
  if (fromPlanned.length > 0) return fromPlanned;
  const changes = Array.isArray(root.resource_changes)
    ? (root.resource_changes as ReadonlyArray<{
        address?: string;
        type?: string;
        change?: { after?: Record<string, unknown> };
      }>)
    : [];
  return changes.map((c) => ({ address: c.address, type: c.type, values: c.change?.after ?? {} }));
}

function mapK8sWorkload(item: Record<string, unknown>): IacResource | null {
  const kind = typeof item.kind === "string" ? item.kind : "";
  if (!/^(Deployment|StatefulSet|DaemonSet|Pod|Job|CronJob)$/.test(kind)) return null;
  const meta = (item.metadata ?? {}) as Record<string, unknown>;
  const name = typeof meta.name === "string" ? meta.name : "unnamed";
  const raw = JSON.stringify(item.spec ?? {});
  return {
    id: `${kind.toLowerCase()}/${name}`,
    kind: "k8s_workload",
    privileged: /"privileged"\s*:\s*true/.test(raw),
    runAsNonRoot: /"runAsNonRoot"\s*:\s*true/.test(raw),
    readOnlyRootFilesystem: /"readOnlyRootFilesystem"\s*:\s*true/.test(raw),
    seccompRuntimeDefault: /"type"\s*:\s*"RuntimeDefault"/.test(raw),
  };
}

/** Parses real `terraform show -json` plans or `kubectl get -o json` cluster snapshots. */
export function parseLiveIacJsonSnapshot(parsed: unknown): readonly IacResource[] {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const obj = parsed as Record<string, unknown>;
  if ("planned_values" in obj || "resource_changes" in obj) {
    return extractTfResources(obj)
      .map(mapTfPlanResource)
      .filter((r): r is IacResource => r !== null);
  }
  if (obj.kind === "List" && Array.isArray(obj.items)) {
    return (obj.items as Record<string, unknown>[])
      .map(mapK8sWorkload)
      .filter((r): r is IacResource => r !== null);
  }
  const single = mapK8sWorkload(obj);
  return single ? [single] : [];
}
