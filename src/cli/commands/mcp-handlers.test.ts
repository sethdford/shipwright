import { describe, expect, test } from "bun:test";
import { type AutopilotReceipt, createAutopilotReceipt } from "../../contexts/delivery";
import { createBoundEnclaveQuote } from "../../contexts/governance";
import {
  buildFleetProofRegistry,
  handleShipwrightMcpRequest,
  SHIPWRIGHT_MCP_TOOLS,
} from "../../contexts/integrations";
import { SAFE_PAYMENT_TOPOLOGY } from "../../contexts/orchestration";
import { listCapabilities } from "../../contexts/platform";
import { createReferencePccBundle } from "../../contexts/quality";
import { sha256Hex } from "../../shared/kernel/sha256";
import { buildShipwrightMcpHandlers } from "./mcp-handlers";

const COLUMN = { name: "id", type: "int", nullable: false, classification: "INTERNAL" };
const SHA = "a".repeat(64);
const PROTO = "message Order { required int64 amount = 1; }";

/** These answer without input: they list things, or say what is unclear or missing in the text. */
const RUNS_WITHOUT_INPUT = new Set([
  "shipwright_capabilities_list",
  "shipwright_model_route",
  "shipwright_cross_family_review_plan",
  "shipwright_harness_audit",
  "shipwright_spec_check",
  "shipwright_spec_clarity",
  "shipwright_spec_faithfulness",
  "shipwright_team_plan",
  "shipwright_fuzz_selftest",
  "shipwright_guard_synthesize",
  "shipwright_campaign_plan",
  // Runs built-in scenarios only, and says so.
  "shipwright_chaos_synthesize",
]);

const QUOTE = createBoundEnclaveQuote({
  platform: "amd-sev-snp",
  measurementSha256: "a".repeat(64),
  tcbVersion: 4,
  debugDisabled: true,
  nonce: "n",
  boundReceiptDigest: "b".repeat(64),
  seed: "test",
});
const AUTOPILOT_RECEIPT: AutopilotReceipt = createAutopilotReceipt(
  {
    runId: "r1",
    service: "checkout-api",
    logOldRoot: "a".repeat(64),
    logNewRoot: "b".repeat(64),
    stages: {
      shadowDbReplayProved: true,
      runtimeDriftCaught: true,
      z3RollbackSafe: true,
      fencedRollbackApplied: true,
      staleFenceRejected: true,
      transparencyConsistencyProved: true,
      zkCircuitConservationProved: true,
    },
  },
  sha256Hex,
);

const ARGS_BY_TOOL: Record<string, Record<string, unknown>> = {
  shipwright_capabilities_list: { domain: "quality" },
  shipwright_model_route: { stage: "build" },
  shipwright_cross_family_review_plan: { authorProvider: "anthropic" },
  shipwright_harness_audit: { runId: "r1", turns: [] },
  shipwright_algo_evolve: { baselineMs: 10, candidateMs: 3.5, mismatchCount: 0, checkedCases: 5 },
  shipwright_spec_check: { text: "# Spec\n- Acceptance criteria: returns 200 OK." },
  shipwright_spec_clarity: { issueText: "Add rate limiting to POST /api/login with 429 status" },
  shipwright_spec_faithfulness: { specText: "x >= 0 and x <= 100" },
  shipwright_redteam_scan: { diff: "+const ok = 1;" },
  shipwright_satisfix_audit: { diff: "+export const ok = true;" },
  shipwright_pcc_verify: { bundle: createReferencePccBundle() },
  shipwright_boundary_check: { envKeys: ["PATH", "HOME"] },
  shipwright_exception_triage: { paths: ["src/contexts/platform/domain/capabilities.ts"] },
  shipwright_trust_tier: { files: ["README.md"], linesChanged: 5, signed: true },
  shipwright_campaign_plan: { campaignId: "camp-1", prs: [] },
  shipwright_canary_evaluate: {
    stage: 1,
    errorRatePct: 0.1,
    p99LatencyMs: 115,
    sampleCount: 300,
  },
  shipwright_counterfactual_blame: {
    incidentId: "inc-1",
    spans: [
      {
        spanId: "build",
        stage: "build",
        actor: "builder",
        modelFamily: "claude",
        tool: "edit",
        targetPath: "src/app.ts",
        outcome: "error",
        anomalyScore: 0.9,
      },
    ],
  },
  shipwright_exp_graph_query: {
    targetFile: "src/app.ts",
    symbols: ["run"],
    nodes: [
      {
        id: "n1",
        topic: "t",
        directive: "d",
        polarity: "require",
        boundFile: "src/app.ts",
        boundSymbols: ["run"],
        boundBlobSha: "abc",
        status: "active",
        weight: 0.9,
        pairedTrials: {
          retrievedSurvived: 8,
          retrievedTotal: 10,
          baselineSurvived: 4,
          baselineTotal: 10,
        },
      },
    ],
  },
  shipwright_ops_plan: {
    target: "checkout-api",
    namespace: "production",
    metric: "p99_latency_ms",
    observed: 920,
    threshold: 500,
    currentReplicas: 4,
  },
  shipwright_data_verify: { baselineSchema: [COLUMN], nextSchema: [{ ...COLUMN, type: "bigint" }] },
  shipwright_iac_audit: {
    path: "main.tf",
    text: 'resource "aws_s3_bucket" "data" {\n  acl = "private"\n  kms_key_id = "k"\n}\n',
  },
  shipwright_supply_chain_verify: {
    packages: [{ name: "zod", version: "3.24.2", sha256: SHA, license: "MIT" }],
    lockfileDigests: { "zod@3.24.2": SHA },
  },
  shipwright_migrate_verify: {
    upSql: "ALTER TABLE orders ADD COLUMN tier TEXT DEFAULT 'std';",
    downSql: "ALTER TABLE orders DROP COLUMN IF EXISTS tier;",
  },
  shipwright_comply_gate: {
    modelId: "router-v16",
    baselineArms: ["swe-holdout"],
    candidateArms: ["swe-holdout"],
    holdoutContaminationRate: 0,
    pairedWins: 8,
    pairedLosses: 0,
    p99LatencyMs: 740,
    maxP99LatencyMs: 1200,
    costPer1kCents: 16,
    maxCostPer1kCents: 25,
  },
  shipwright_protocol_verify: { protocol: "lease", steps: 4 },
  shipwright_zk_prove: {
    statementId: "s1",
    claims: [{ key: "soc2", value: "true" }],
    discloseKeys: ["soc2"],
  },
  shipwright_runtime_attest: {
    baseline: {
      service: "api",
      namespace: "production",
      expectedBinarySha256: SHA,
      expectedConfigSha256: SHA,
      expectedSchemaSha256: SHA,
      allowedEgressPorts: [443],
      maxP99LatencyMs: 250,
      totalReplicas: 8,
      minQuorumReplicas: 6,
      maxBlastRadiusPct: 25,
    },
    snapshot: {
      observedBinarySha256: SHA,
      observedConfigSha256: SHA,
      observedSchemaSha256: SHA,
      observedEgressPorts: [443],
      observedP99LatencyMs: 120,
      affectedReplicas: 0,
    },
  },
  shipwright_contract_verify: { path: "api.proto", baseText: PROTO, headText: PROTO },
  shipwright_mesh_verify: {
    registry: buildFleetProofRegistry(
      [{ repoId: "a/b", org: "a", commitSha: "c1", contractDigest: SHA, receiptDigest: SHA }],
      "test",
    ),
    dependencies: { "a/b": [] },
    targetRepo: "a/b",
  },
  shipwright_enclave_verify: { quote: QUOTE, measurement: "a".repeat(64) },
  shipwright_compose_verify: { topology: SAFE_PAYMENT_TOPOLOGY },
  shipwright_autopilot_verify: { receipt: AUTOPILOT_RECEIPT },
};

async function callTool(name: string, args: Record<string, unknown>) {
  const request = {
    jsonrpc: "2.0",
    id: name,
    method: "tools/call",
    params: { name, arguments: args },
  };
  const res = await handleShipwrightMcpRequest(request, buildShipwrightMcpHandlers());
  return res.result as { isError: boolean; structuredContent: unknown };
}

describe("36-tool Shipwright DDD, Enterprise & v18 Frontier MCP server", () => {
  test("exposes 36 tools, 1-to-1 with capability catalog and handler registry", () => {
    const handlers = buildShipwrightMcpHandlers();
    expect(SHIPWRIGHT_MCP_TOOLS).toHaveLength(36);
    const catalogMcp = new Set(listCapabilities({ mcpOnly: true }).map((c) => c.mcpTool));
    for (const tool of SHIPWRIGHT_MCP_TOOLS) {
      expect(typeof handlers[tool.name]).toBe("function");
      expect(catalogMcp.has(tool.name)).toBe(true);
    }
  });

  test("runs every tool on the data it was given", async () => {
    for (const tool of SHIPWRIGHT_MCP_TOOLS) {
      const res = await callTool(tool.name, ARGS_BY_TOOL[tool.name] ?? {});
      expect({ tool: tool.name, isError: res.isError }).toEqual({
        tool: tool.name,
        isError: false,
      });
      expect(res.structuredContent).toBeDefined();
    }
  });

  test("a tool that was given nothing reports an error, never a pass", async () => {
    const needInput = SHIPWRIGHT_MCP_TOOLS.filter((t) => !RUNS_WITHOUT_INPUT.has(t.name));
    expect(needInput.length).toBeGreaterThan(18);
    for (const tool of needInput) {
      const res = await callTool(tool.name, {});
      expect({ tool: tool.name, isError: res.isError }).toEqual({ tool: tool.name, isError: true });
    }
  });

  test("the merge kernel judges the bundle it is given", async () => {
    const bad = { ...createReferencePccBundle(), mutation: { killed: 0, total: 20, killPct: 0 } };
    const res = await callTool("shipwright_pcc_verify", { bundle: bad });
    expect(res.structuredContent).toMatchObject({ verdict: "REJECT_PROOF_FAILED" });
  });

  test("a confidential claim cannot be disclosed", async () => {
    const claims = [{ key: "revenue", value: "48920000", confidential: true }];
    const args = { statementId: "s", claims, discloseKeys: ["revenue"] };
    expect((await callTool("shipwright_zk_prove", args)).isError).toBe(true);
  });

  test("an edited quote, receipt or topology fails and is never called trusted", async () => {
    const wrongMeasurement = { quote: QUOTE, measurement: "c".repeat(64) };
    const edited = { receipt: { ...AUTOPILOT_RECEIPT, service: "other" } };
    const untrusted = { intact: false, sealedByTrustedKey: false };
    const enclave = await callTool("shipwright_enclave_verify", wrongMeasurement);
    expect(enclave.structuredContent).toMatchObject(untrusted);
    const autopilot = await callTool("shipwright_autopilot_verify", edited);
    expect(autopilot.structuredContent).toMatchObject(untrusted);
    const slow = { topology: { ...SAFE_PAYMENT_TOPOLOGY, endToEndSloMs: 1 } };
    const compose = await callTool("shipwright_compose_verify", slow);
    expect(compose.structuredContent).toMatchObject({ passed: false, sloSatisfied: false });
  });
});
