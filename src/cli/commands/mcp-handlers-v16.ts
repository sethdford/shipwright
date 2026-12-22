/** In-process MCP handlers for the 6 v16.0 Enterprise Domain Packs (ADR-0041, ADR-0045). */
import { auditMigrationPlan } from "../../contexts/delivery";
import {
  auditIacManifest,
  evaluateMlReleaseGate,
  parseIacManifestText,
} from "../../contexts/governance";
import type { McpToolHandler } from "../../contexts/integrations";
import { planRemediationFromAlert } from "../../contexts/orchestration";
import {
  auditColumnIfcFlow,
  auditSbomAndLockfile,
  checkSchemaEvolution,
} from "../../contexts/quality";
import { type McpArgs, needList, needNumber, needObject, needText } from "./mcp-args";

const ALERT_METRICS = ["error_rate_pct", "p99_latency_ms", "oom_kills", "saturation_pct"] as const;
const MIGRATION_PHASES = ["expand", "backfill", "contract"] as const;

function handleOpsPlan(a: McpArgs) {
  const metric = ALERT_METRICS.find((m) => m === a.metric);
  if (!metric) throw new Error(`"metric" must be one of ${ALERT_METRICS.join(", ")}`);
  return planRemediationFromAlert({
    service: needText(a, "target"),
    namespace: needText(a, "namespace"),
    metric,
    observed: needNumber(a, "observed"),
    threshold: needNumber(a, "threshold"),
    currentReplicas: needNumber(a, "currentReplicas"),
  });
}

function handleDataVerify(a: McpArgs) {
  const hasSchema = a.baselineSchema !== undefined || a.nextSchema !== undefined;
  const hasLineage = a.lineage !== undefined;
  if (!hasSchema && !hasLineage) {
    throw new Error("nothing was checked: pass baselineSchema and nextSchema, or lineage");
  }
  const schema = hasSchema
    ? checkSchemaEvolution(needList(a, "baselineSchema"), needList(a, "nextSchema"))
    : null;
  const ifc = hasLineage ? auditColumnIfcFlow(needList(a, "lineage")) : null;
  return {
    schemaCompatible: schema ? schema.compatible : "not checked",
    ifcSafe: ifc ? ifc.passed : "not checked",
    violations: [...(schema?.violations ?? []), ...(ifc?.violations ?? [])],
  };
}

function handleIacAudit(a: McpArgs) {
  const resources = parseIacManifestText(needText(a, "path"), needText(a, "text"));
  if (resources.length === 0) {
    throw new Error("nothing was checked: no Terraform or Kubernetes resources found in the text");
  }
  const audit = auditIacManifest(resources);
  return { iacSafe: audit.safe, resourceCount: resources.length, violations: audit.violations };
}

function handleSupplyChainVerify(a: McpArgs) {
  const advisories = Array.isArray(a.advisories) ? a.advisories : null;
  const audit = auditSbomAndLockfile(
    needList(a, "packages"),
    needObject<Record<string, string>>(a, "lockfileDigests"),
    advisories ?? [],
  );
  return { ...audit, cveScan: advisories ? "checked against the advisories given" : "not run" };
}

function handleMigrateVerify(a: McpArgs) {
  const phase = MIGRATION_PHASES.find((p) => p === (a.phase ?? "expand"));
  if (!phase) throw new Error(`"phase" must be one of ${MIGRATION_PHASES.join(", ")}`);
  const audit = auditMigrationPlan({
    id: typeof a.id === "string" ? a.id : "mcp_migration",
    phase,
    upSql: needText(a, "upSql"),
    downSql: typeof a.downSql === "string" ? a.downSql : "",
    dualVersionCompatible: true,
  });
  return { ...audit, dualVersionCheck: "not run" };
}

function handleComplyGate(a: McpArgs) {
  const ml = evaluateMlReleaseGate({
    modelId: needText(a, "modelId"),
    baselineArms: needList(a, "baselineArms"),
    candidateArms: needList(a, "candidateArms"),
    holdoutContaminationRate: needNumber(a, "holdoutContaminationRate"),
    pairedWins: needNumber(a, "pairedWins"),
    pairedLosses: needNumber(a, "pairedLosses"),
    p99LatencyMs: needNumber(a, "p99LatencyMs"),
    maxP99LatencyMs: needNumber(a, "maxP99LatencyMs"),
    costPer1kCents: needNumber(a, "costPer1kCents"),
    maxCostPer1kCents: needNumber(a, "maxCostPer1kCents"),
  });
  return { mlApproved: ml.approved, violations: ml.violations };
}

export function buildV16McpHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_ops_plan: handleOpsPlan,
    shipwright_data_verify: handleDataVerify,
    shipwright_iac_audit: handleIacAudit,
    shipwright_supply_chain_verify: handleSupplyChainVerify,
    shipwright_migrate_verify: handleMigrateVerify,
    shipwright_comply_gate: handleComplyGate,
  };
}
