import { describe, expect, test } from "bun:test";
import { type AutopilotReceipt, createAutopilotReceipt } from "../../contexts/delivery";
import { complianceSha256Hex, createBoundEnclaveQuote } from "../../contexts/governance";
import { handleShipwrightMcpRequest, SHIPWRIGHT_MCP_TOOLS } from "../../contexts/integrations";
import { listCapabilities } from "../../contexts/platform";
import { buildShipwrightMcpHandlers } from "./mcp-handlers";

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
  complianceSha256Hex,
);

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

  test("executes all 36 MCP tools cleanly via JSON-RPC 2.0", async () => {
    const handlers = buildShipwrightMcpHandlers();
    const argsByTool: Record<string, Record<string, unknown>> = {
      shipwright_capabilities_list: { domain: "quality" },
      shipwright_model_route: { stage: "build", tier: "M" },
      shipwright_cross_family_review_plan: { authorProvider: "anthropic" },
      shipwright_harness_audit: { runId: "r1", turns: [] },
      shipwright_algo_evolve: { baselineMs: 10, candidateMs: 3.5, mismatchCount: 0 },
      shipwright_spec_check: { text: "# Spec\n- Acceptance criteria: returns 200 OK." },
      shipwright_spec_clarity: {
        issueText: "Add rate limiting to POST /api/login with 429 status",
      },
      shipwright_spec_faithfulness: { specText: "x >= 0 and x <= 100" },
      shipwright_team_plan: { complexity: 5, labels: ["security"] },
      shipwright_redteam_scan: { diff: "+const ok = 1;" },
      shipwright_satisfix_audit: { diff: "+export const ok = true;" },
      shipwright_fuzz_selftest: { seed: 42, iterations: 15 },
      shipwright_pcc_verify: { demo: true },
      shipwright_guard_synthesize: { contractId: "billing_v1", maxSpendCents: 25000 },
      shipwright_boundary_check: {
        envKeys: ["PATH", "HOME"],
        confidence: 0.9,
        blastRadiusFiles: 2,
      },
      shipwright_exception_triage: { paths: ["src/contexts/platform/domain/capabilities.ts"] },
      shipwright_trust_tier: { files: ["README.md"], linesChanged: 5, signed: true },
      shipwright_campaign_plan: {
        campaignId: "c1",
        prs: [
          {
            id: "pr-1",
            title: "Step 1",
            ownedPaths: ["src/a.ts"],
            dependsOn: [],
            exportedContracts: [],
            consumedContracts: [],
          },
        ],
      },
      shipwright_canary_evaluate: {
        stage: 1,
        errorRatePct: 0.1,
        p99LatencyMs: 115,
        sampleCount: 300,
      },
      shipwright_counterfactual_blame: { incidentId: "inc-1" },
      shipwright_exp_graph_query: { changedFiles: {}, symbols: ["FenceToken"] },
      shipwright_ops_plan: { target: "checkout-api", namespace: "production", currentReplicas: 4 },
      shipwright_data_verify: { declassifier: "hash_sha256" },
      shipwright_iac_audit: { workload: "checkout-api", privileged: false },
      shipwright_supply_chain_verify: { packageName: "zod", version: "3.24.2" },
      shipwright_migrate_verify: { id: "20261222_loyalty" },
      shipwright_comply_gate: { modelId: "router-v16", dropArm: false },
      shipwright_protocol_verify: { protocol: "lease", steps: 4 },
      shipwright_zk_prove: { statementId: "test-zk-1" },
      shipwright_runtime_attest: { service: "checkout-api", simulateDrift: false },
      shipwright_contract_verify: { breaking: false },
      shipwright_mesh_verify: { targetRepo: "acme/checkout-web" },
      shipwright_enclave_verify: { quote: QUOTE, measurement: "a".repeat(64) },
      shipwright_compose_verify: { topology: "safe" },
      shipwright_chaos_synthesize: { scenarioId: "stale_epoch_race" },
      shipwright_autopilot_verify: { receipt: AUTOPILOT_RECEIPT },
    };

    for (const tool of SHIPWRIGHT_MCP_TOOLS) {
      const res = await handleShipwrightMcpRequest(
        {
          jsonrpc: "2.0",
          id: tool.name,
          method: "tools/call",
          params: { name: tool.name, arguments: argsByTool[tool.name] ?? {} },
        },
        handlers,
      );
      expect(res.error).toBeUndefined();
      const result = res.result as { isError: boolean; structuredContent: unknown };
      expect(result.isError).toBe(false);
      expect(result.structuredContent).toBeDefined();
    }
  });

  test("enclave and autopilot tools judge the caller's file and never call it trusted", async () => {
    const h = buildShipwrightMcpHandlers();
    const enclave = h.shipwright_enclave_verify;
    const autopilot = h.shipwright_autopilot_verify;
    if (!enclave || !autopilot) throw new Error("handlers missing");
    const call = async (fn: typeof enclave, a: Record<string, unknown>) => fn(a);
    expect(call(enclave, {})).rejects.toThrow("nothing was checked");
    expect(call(autopilot, {})).rejects.toThrow("nothing was checked");
    expect(await call(enclave, { quote: QUOTE, measurement: "c".repeat(64) })).toMatchObject({
      intact: false,
      sealedByTrustedKey: false,
    });
    expect(
      await call(autopilot, { receipt: { ...AUTOPILOT_RECEIPT, service: "other" } }),
    ).toMatchObject({ intact: false, sealedByTrustedKey: false });
  });
});
