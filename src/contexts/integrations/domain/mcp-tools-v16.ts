/** MCP tool definitions for the v16.0 Enterprise Packs (ADR-0041). Each checks the caller's own data. */
const str = { type: "string" };
const num = { type: "number" };
const objects = { type: "array", items: { type: "object" } };
const strings = { type: "array", items: { type: "string" } };

function obj(properties: Record<string, unknown>, required: readonly string[] = []) {
  return { type: "object" as const, properties, required };
}

export const MCP_TOOLS_V16 = [
  {
    name: "shipwright_ops_plan",
    description:
      "Plan a bounded remediation with its inverse rollback for an alert. Returns the plan and an SMT obligation that is not solved here.",
    inputSchema: obj(
      {
        target: str,
        namespace: str,
        metric: {
          type: "string",
          enum: ["error_rate_pct", "p99_latency_ms", "oom_kills", "saturation_pct"],
        },
        observed: num,
        threshold: num,
        currentReplicas: num,
      },
      ["target", "namespace", "metric", "observed", "threshold", "currentReplicas"],
    ),
  },
  {
    name: "shipwright_data_verify",
    description:
      "Check that a table schema change is backward compatible, and that personal data does not flow to a less protected table.",
    inputSchema: obj({ baselineSchema: objects, nextSchema: objects, lineage: objects }),
  },
  {
    name: "shipwright_iac_audit",
    description: "Audit the text of a Terraform or Kubernetes file against the security policy.",
    inputSchema: obj({ path: str, text: str }, ["path", "text"]),
  },
  {
    name: "shipwright_supply_chain_verify",
    description:
      "Compare packages with lockfile SHA-256 digests, and with the advisories given, if any.",
    inputSchema: obj(
      { packages: objects, lockfileDigests: { type: "object" }, advisories: objects },
      ["packages", "lockfileDigests"],
    ),
  },
  {
    name: "shipwright_migrate_verify",
    description:
      "Audit database migration SQL for expand-contract lock safety and rollback reversibility.",
    inputSchema: obj(
      {
        id: str,
        upSql: str,
        downSql: str,
        phase: { type: "string", enum: ["expand", "backfill", "contract"] },
      },
      ["upSql"],
    ),
  },
  {
    name: "shipwright_comply_gate",
    description: "Evaluate the ML release gate for a candidate model from its measured results.",
    inputSchema: obj(
      {
        modelId: str,
        baselineArms: strings,
        candidateArms: strings,
        holdoutContaminationRate: num,
        pairedWins: num,
        pairedLosses: num,
        p99LatencyMs: num,
        maxP99LatencyMs: num,
        costPer1kCents: num,
        maxCostPer1kCents: num,
      },
      [
        "modelId",
        "baselineArms",
        "candidateArms",
        "holdoutContaminationRate",
        "pairedWins",
        "pairedLosses",
        "p99LatencyMs",
        "maxP99LatencyMs",
        "costPer1kCents",
        "maxCostPer1kCents",
      ],
    ),
  },
];
