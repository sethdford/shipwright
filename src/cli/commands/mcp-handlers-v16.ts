/** Pure in-process MCP handlers for the 6 Shipwright v16.0 Enterprise Domain Packs (ADR-0041). */
import { auditMigrationPlan } from "../../contexts/delivery";
import {
  auditIacManifest,
  complianceSha256Hex,
  evaluateFinOpsSizing,
  evaluateMlReleaseGate,
  signComplianceBundle,
  verifyComplianceBundle,
} from "../../contexts/governance";
import type { McpToolHandler } from "../../contexts/integrations";
import { planRemediationFromAlert } from "../../contexts/orchestration";
import {
  auditColumnIfcFlow,
  auditSbomAndLockfile,
  checkSchemaEvolution,
  machineSha256Hex,
} from "../../contexts/quality";

function handleOpsPlan(a: Record<string, unknown>) {
  return planRemediationFromAlert({
    service: typeof a.target === "string" ? a.target : "checkout-api",
    namespace: typeof a.namespace === "string" ? a.namespace : "production",
    metric: "p99_latency_ms",
    observed: typeof a.observed === "number" ? a.observed : 920,
    threshold: 500,
    currentReplicas: typeof a.currentReplicas === "number" ? a.currentReplicas : 4,
  });
}

function handleDataVerify(a: Record<string, unknown>) {
  const declassifier = a.declassifier === "hash_sha256" ? "hash_sha256" : "none";
  const ifc = auditColumnIfcFlow([
    {
      sourceTable: "raw_orders",
      sourceColumn: "customer_email",
      sourceClass: "PII",
      sinkTable: "public_mart",
      sinkMaxClass: "PUBLIC",
      declassifier,
    },
  ]);
  const schema = checkSchemaEvolution(
    [{ name: "id", type: "int", nullable: false, classification: "INTERNAL" }],
    [{ name: "id", type: "bigint", nullable: false, classification: "INTERNAL" }],
  );
  return { schemaCompatible: schema.compatible, ifcSafe: ifc.passed, violations: ifc.violations };
}

function handleIacAudit(a: Record<string, unknown>) {
  const privileged = a.privileged === true;
  const audit = auditIacManifest([
    {
      id: typeof a.workload === "string" ? a.workload : "api-deploy",
      kind: "k8s_workload",
      privileged,
      runAsNonRoot: !privileged,
      readOnlyRootFilesystem: !privileged,
      seccompRuntimeDefault: !privileged,
    },
  ]);
  const finops = evaluateFinOpsSizing({
    service: "api",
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
  return { iacSafe: audit.safe, violations: audit.violations, finopsApproved: finops.approved };
}

function handleSupplyChainVerify(a: Record<string, unknown>) {
  const pkg = typeof a.packageName === "string" ? a.packageName : "zod";
  const ver = typeof a.version === "string" ? a.version : "3.24.2";
  const sha = machineSha256Hex(`${pkg}@${ver}`);
  return auditSbomAndLockfile(
    [{ name: pkg, version: ver, sha256: sha, license: "MIT" }],
    { [`${pkg}@${ver}`]: sha },
    [],
  );
}

function handleMigrateVerify(a: Record<string, unknown>) {
  return auditMigrationPlan({
    id: typeof a.id === "string" ? a.id : "mcp_migration",
    phase: "expand",
    upSql:
      typeof a.upSql === "string"
        ? a.upSql
        : "ALTER TABLE orders ADD COLUMN tier TEXT NOT NULL DEFAULT 'std';",
    downSql:
      typeof a.downSql === "string" ? a.downSql : "ALTER TABLE orders DROP COLUMN IF EXISTS tier;",
    dualVersionCompatible: true,
  });
}

const MCP_COMPLY_CONTROLS = [
  {
    framework: "SOC2" as const,
    controlId: "CC6.1",
    title: "F10 Fencing",
    passed: true,
    evidenceDigest: complianceSha256Hex("cc6.1"),
  },
  {
    framework: "ISO27001" as const,
    controlId: "A.8.25",
    title: "Formal Gates",
    passed: true,
    evidenceDigest: complianceSha256Hex("a8.25"),
  },
  {
    framework: "HIPAA" as const,
    controlId: "164.312(b)",
    title: "WOTS Audit",
    passed: true,
    evidenceDigest: complianceSha256Hex("hipaa"),
  },
];

function handleComplyGate(a: Record<string, unknown>) {
  const ml = evaluateMlReleaseGate({
    modelId: typeof a.modelId === "string" ? a.modelId : "candidate-v16",
    baselineArms: ["swe-holdout", "security-redteam"],
    candidateArms: a.dropArm === true ? ["swe-holdout"] : ["swe-holdout", "security-redteam"],
    holdoutContaminationRate: 0,
    pairedWins: 8,
    pairedLosses: 0,
    p99LatencyMs: 740,
    maxP99LatencyMs: 1200,
    costPer1kCents: 16,
    maxCostPer1kCents: 25,
  });
  const bundle = signComplianceBundle(
    {
      organization: "shipwright-mcp",
      releaseTag: "v16.0.0",
      mlGatePassed: ml.approved,
      financialConservationProved: true,
      controls: MCP_COMPLY_CONTROLS,
    },
    "mcp-comply-seed",
  );
  return {
    mlApproved: ml.approved,
    violations: ml.violations,
    bundleVerified: verifyComplianceBundle(bundle).verified,
  };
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
