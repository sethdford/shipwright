/**
 * Governed MCP Tool Catalog (F1 pure domain).
 * Exposes 21 normalized, single-purpose DDD tools spanning all Shipwright bounded contexts.
 */

import { MCP_TOOLS_V16 } from "./mcp-tools-v16";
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
    inputSchema: obj(
      {
        baselineMs: { type: "number" },
        candidateMs: { type: "number" },
        mismatchCount: { type: "number" },
        checkedCases: { type: "number" },
      },
      ["baselineMs", "candidateMs", "mismatchCount", "checkedCases"],
    ),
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
      "Run deterministic SWE-Fuzz fuzzer on a planted bug: it finds the crash and its shortest input.",
    inputSchema: obj({ seed: { type: "number" }, iterations: { type: "number" } }),
  },
  {
    name: "shipwright_pcc_verify",
    description:
      "Verify an 8-gate Proof-Carrying Change bundle for fail-closed ALLOW_ZERO_HUMAN_MERGE authorization.",
    inputSchema: obj({ bundle: { type: "object" } }, ["bundle"]),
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
      ["files", "linesChanged"],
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
    inputSchema: obj(
      {
        stage: { type: "number" },
        errorRatePct: { type: "number" },
        p99LatencyMs: { type: "number" },
        sampleCount: { type: "number" },
      },
      ["stage", "errorRatePct", "p99LatencyMs", "sampleCount"],
    ),
  },
  // Observability & Learning
  {
    name: "shipwright_counterfactual_blame",
    description:
      "Compute counterfactual multi-agent root-cause responsibility scores over causal execution spans.",
    inputSchema: obj(
      { incidentId: { type: "string" }, spans: { type: "array", items: { type: "object" } } },
      ["spans"],
    ),
  },
  {
    name: "shipwright_exp_graph_query",
    description:
      "Query the anti-inflation SHA-256 code-invalidated ExpGraph for active positive-lift portable lessons.",
    inputSchema: obj(
      {
        nodes: { type: "array", items: { type: "object" } },
        targetFile: { type: "string" },
        changedFiles: { type: "object" },
        symbols: { type: "array", items: { type: "string" } },
      },
      ["nodes", "targetFile"],
    ),
  },
  ...MCP_TOOLS_V16,
  ...MCP_TOOLS_V17,
  ...MCP_TOOLS_V18,
];
