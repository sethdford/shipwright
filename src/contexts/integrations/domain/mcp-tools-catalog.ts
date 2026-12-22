/**
 * Governed MCP Tool Catalog (F1 pure domain).
 * Exposes 21 normalized, single-purpose DDD tools spanning all Shipwright bounded contexts.
 */

import { MCP_TOOLS_V17 } from "./mcp-tools-v17";
import { MCP_TOOLS_V18 } from "./mcp-tools-v18";

export interface McpToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

const obj = (
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): Record<string, unknown> => ({
  type: "object",
  properties,
  ...(required.length > 0 ? { required } : {}),
});

export const SHIPWRIGHT_MCP_TOOLS: readonly McpToolSpec[] = [
  // Discovery (platform / integrations)
  {
    name: "shipwright_capabilities_list",
    description:
      "List normalized DDD Shipwright capabilities, side-effect classes, CLI routes, and MCP tool bindings.",
    inputSchema: obj({
      domain: { type: "string" },
      mcpOnly: { type: "boolean" },
    }),
  },
  // Intelligence
  {
    name: "shipwright_model_route",
    description:
      "Select the highest-ROI provider and model for a pipeline stage and complexity tier.",
    inputSchema: obj(
      {
        stage: { type: "string", enum: ["triage", "plan", "build", "test", "review", "redteam"] },
        tier: { type: "string", enum: ["S", "M", "L", "XL"] },
        providers: { type: "array", items: { type: "string" } },
      },
      ["stage"],
    ),
  },
  {
    name: "shipwright_cross_family_review_plan",
    description: "Select an independent model family to adversarially review a candidate patch.",
    inputSchema: obj(
      {
        authorProvider: { type: "string", enum: ["anthropic", "openai", "google", "local"] },
        providers: { type: "array", items: { type: "string" } },
      },
      ["authorProvider"],
    ),
  },
  {
    name: "shipwright_harness_audit",
    description:
      "Audit HarnessTax token/latency overhead across agent turns and recommend safe gate prunes.",
    inputSchema: obj({
      runId: { type: "string" },
      turns: { type: "array", items: { type: "object" } },
    }),
  },
  {
    name: "shipwright_algo_evolve",
    description:
      "Run AlphaEvolve behavioral-equivalence selection across candidate algorithm variants.",
    inputSchema: obj({
      baselineMs: { type: "number" },
      candidateMs: { type: "number" },
      mismatchCount: { type: "number" },
    }),
  },
  // Planning
  {
    name: "shipwright_spec_check",
    description:
      "Evaluate a specification document for ambiguity, unresolved placeholders, and testable criteria.",
    inputSchema: obj({ text: { type: "string" } }, ["text"]),
  },
  {
    name: "shipwright_spec_clarity",
    description:
      "Score issue ambiguity entropy (SGVR gate) and return ranked clarifying questions when ambiguous.",
    inputSchema: obj({ issueText: { type: "string" }, maxEntropy: { type: "number" } }, [
      "issueText",
    ]),
  },
  {
    name: "shipwright_spec_faithfulness",
    description:
      "Run 4-bucket Verus-SpecGym spec faithfulness probes on a specification to prove intent fidelity.",
    inputSchema: obj({ specText: { type: "string" } }, ["specText"]),
  },
  // Teams
  {
    name: "shipwright_team_plan",
    description:
      "Size work tier (xs-xl) and compose the optimal Shipwright agent team topology & budget.",
    inputSchema: obj({
      complexity: { type: "number" },
      labels: { type: "array", items: { type: "string" } },
      budgetUsd: { type: "number" },
    }),
  },
  // Quality
  {
    name: "shipwright_redteam_scan",
    description:
      "Run static adversarial pattern scan on a unified diff before exploit-gated PoC verification.",
    inputSchema: obj({ diff: { type: "string" } }, ["diff"]),
  },
  {
    name: "shipwright_satisfix_audit",
    description:
      "Detect agent test-cheating, empty catches, TODO stubs, and satisficing shortcuts in a diff.",
    inputSchema: obj({ diff: { type: "string" } }, ["diff"]),
  },
  {
    name: "shipwright_fuzz_selftest",
    description:
      "Run deterministic SWE-Fuzz coverage-guided crash fuzzer with delta-minimized reproducers.",
    inputSchema: obj({ seed: { type: "number" }, iterations: { type: "number" } }),
  },
  {
    name: "shipwright_pcc_verify",
    description:
      "Verify an 8-gate Proof-Carrying Change bundle for fail-closed ALLOW_ZERO_HUMAN_MERGE authorization.",
    inputSchema: obj({ demo: { type: "boolean" } }),
  },
  // Governance
  {
    name: "shipwright_guard_synthesize",
    description:
      "Synthesize a standalone TypeScript runtime guard & Z3 QF_LIA soundness proof from a locked contract.",
    inputSchema: obj({
      contractId: { type: "string" },
      maxSpendCents: { type: "number" },
      allowedRoles: { type: "array", items: { type: "number" } },
      forbiddenPiiFields: { type: "array", items: { type: "string" } },
    }),
  },
  {
    name: "shipwright_boundary_check",
    description:
      "Check 5-layer PASAC boundary assurance (exposed secret env vars and safe-exit abstention policy).",
    inputSchema: obj({
      envKeys: { type: "array", items: { type: "string" } },
      confidence: { type: "number" },
      blastRadiusFiles: { type: "number" },
    }),
  },
  {
    name: "shipwright_exception_triage",
    description:
      "Classify changed file paths to determine zero-human auto-merge vs mandatory human exception review.",
    inputSchema: obj({ paths: { type: "array", items: { type: "string" } } }, ["paths"]),
  },
  // Delivery
  {
    name: "shipwright_trust_tier",
    description: "Classify diff paths into Shipwright SLSA/in-toto risk tiers (T0-T3).",
    inputSchema: obj(
      {
        files: { type: "array", items: { type: "string" } },
        linesChanged: { type: "number" },
        signed: { type: "boolean" },
      },
      ["files"],
    ),
  },
  {
    name: "shipwright_campaign_plan",
    description:
      "Plan conflict-free topological multi-PR SWE-EVO release waves from a campaign manifest.",
    inputSchema: obj(
      {
        campaignId: { type: "string" },
        prs: { type: "array", items: { type: "object" } },
      },
      ["prs"],
    ),
  },
  {
    name: "shipwright_canary_evaluate",
    description:
      "Evaluate progressive canary rollout telemetry (error rate, p99 latency, samples) for advance/hold/rollback.",
    inputSchema: obj({
      stage: { type: "number" },
      errorRatePct: { type: "number" },
      p99LatencyMs: { type: "number" },
      sampleCount: { type: "number" },
    }),
  },
  // Observability & Learning
  {
    name: "shipwright_counterfactual_blame",
    description:
      "Compute counterfactual multi-agent root-cause responsibility scores over causal execution spans.",
    inputSchema: obj({
      incidentId: { type: "string" },
      spans: { type: "array", items: { type: "object" } },
    }),
  },
  {
    name: "shipwright_exp_graph_query",
    description:
      "Query the anti-inflation SHA-256 code-invalidated ExpGraph for active positive-lift portable lessons.",
    inputSchema: obj({
      changedFiles: { type: "object" },
      symbols: { type: "array", items: { type: "string" } },
    }),
  },
  // v16.0 Universal Control Plane Enterprise Packs (ADR-0041)
  {
    name: "shipwright_ops_plan",
    description:
      "Plan a blast-radius-bounded AIOps remediation with inverse rollback and Z3 QF_LIA proof obligation.",
    inputSchema: obj({
      target: { type: "string" },
      namespace: { type: "string" },
      currentReplicas: { type: "number" },
      proposedReplicas: { type: "number" },
    }),
  },
  {
    name: "shipwright_data_verify",
    description:
      "Verify data pipeline schema evolution and column-level PII/PCI IFC non-interference.",
    inputSchema: obj({ declassifier: { type: "string", enum: ["none", "hash_sha256"] } }),
  },
  {
    name: "shipwright_iac_audit",
    description:
      "Audit Terraform/Kubernetes IaC security policies and Cloud FinOps p99 right-sizing bounds.",
    inputSchema: obj({ workload: { type: "string" }, privileged: { type: "boolean" } }),
  },
  {
    name: "shipwright_supply_chain_verify",
    description: "Audit CycloneDX SBOM + lockfile SHA-256 pinning and reachable CVE policy.",
    inputSchema: obj({ packageName: { type: "string" }, version: { type: "string" } }),
  },
  {
    name: "shipwright_migrate_verify",
    description:
      "Audit online database DDL migrations for expand-contract lock safety and rollback reversibility.",
    inputSchema: obj({
      id: { type: "string" },
      upSql: { type: "string" },
      downSql: { type: "string" },
    }),
  },
  {
    name: "shipwright_comply_gate",
    description:
      "Evaluate ML/LLM Honesty Lock release gate and verify WOTS-SHA256-w16 SOC2/ISO27001/HIPAA evidence.",
    inputSchema: obj({ modelId: { type: "string" }, dropArm: { type: "boolean" } }),
  },
  ...MCP_TOOLS_V17,
  ...MCP_TOOLS_V18,
];
