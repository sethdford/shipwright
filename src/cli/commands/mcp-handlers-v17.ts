/**
 * Shipwright v17.0 (ADR-0042): Pure in-process MCP handlers for the 5 new governed v17 tools
 * (`protocol`, `zk`, `runtime`, `contract`, `mesh`) — bringing Shipwright to 32 governed MCP tools.
 */
import { createZkDisclosureProof, verifyZkDisclosureProof } from "../../contexts/governance";
import {
  buildFleetProofRegistry,
  createProofCarryingA2AHandoff,
  type McpToolHandler,
  meshSha256Hex,
  verifyFederatedMesh,
  verifyProofCarryingA2AHandoff,
} from "../../contexts/integrations";
import { evaluateRuntimeDrift } from "../../contexts/orchestration";
import {
  auditContractEvolution,
  compileProtocolSafetyBmc,
  DISTRIBUTED_SAGA_PROTOCOL,
  SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
} from "../../contexts/quality";

function handleProtocolVerify(a: Record<string, unknown>) {
  const which = typeof a.protocol === "string" ? a.protocol : "lease";
  const steps = typeof a.steps === "number" ? Math.max(1, Math.min(12, Math.trunc(a.steps))) : 6;
  const spec =
    which === "saga"
      ? { ...DISTRIBUTED_SAGA_PROTOCOL, steps }
      : { ...SHIPWRIGHT_FENCED_LEASE_PROTOCOL, steps };
  const compiled = compileProtocolSafetyBmc(spec);
  return {
    protocol: spec.name,
    valid: compiled.valid,
    steps: compiled.steps,
    variableCount: compiled.variableCount,
    transitionCount: compiled.transitionCount,
    smtLines: compiled.smt2.split("\n").length,
  };
}

function handleZkProve(a: Record<string, unknown>) {
  const statementId = typeof a.statementId === "string" ? a.statementId : "mcp-zk-audit";
  const proof = createZkDisclosureProof({
    statementId,
    claims: [
      { key: "soc2_controls_passed", value: "true" },
      { key: "reachable_high_cves", value: "0" },
      { key: "ledger_balanced", value: "true" },
      { key: "proprietary_revenue_usd", value: "48920000_SECRET", confidential: true },
    ],
    discloseKeys: ["soc2_controls_passed", "reachable_high_cves", "ledger_balanced"],
    witnessSeed: `mcp-zk-${statementId}`,
  });
  const verified = verifyZkDisclosureProof(proof);
  return {
    verified: verified.verified,
    disclosedCount: verified.disclosedCount,
    redactedLeafCount: verified.redactedLeafCount,
    merkleRoot: proof.merkleRoot,
    zeroSecretLeak: !JSON.stringify(proof).includes("48920000_SECRET"),
  };
}

function handleRuntimeAttest(a: Record<string, unknown>) {
  const service = typeof a.service === "string" ? a.service : "checkout-api";
  const simulateDrift = a.simulateDrift === true;
  const binHash = "a".repeat(64);
  return evaluateRuntimeDrift(
    {
      service,
      namespace: "production",
      expectedBinarySha256: binHash,
      expectedConfigSha256: "b".repeat(64),
      expectedSchemaSha256: "c".repeat(64),
      allowedEgressPorts: [443, 5432],
      maxP99LatencyMs: 250,
      totalReplicas: 8,
      minQuorumReplicas: 6,
      maxBlastRadiusPct: 25,
    },
    {
      observedBinarySha256: simulateDrift ? "f".repeat(64) : binHash,
      observedConfigSha256: "b".repeat(64),
      observedSchemaSha256: "c".repeat(64),
      observedEgressPorts: simulateDrift ? [443, 4444] : [443, 5432],
      observedP99LatencyMs: simulateDrift ? 410 : 120,
      affectedReplicas: simulateDrift ? 1 : 0,
    },
  );
}

function handleContractVerify(a: Record<string, unknown>) {
  const breaking = a.breaking === true;
  return auditContractEvolution(
    {
      name: "orders-v1",
      format: "ir",
      operations: [
        {
          name: "POST /v1/orders",
          requestFields: [
            { name: "amountCents", type: "integer", required: true, min: 100, max: 100_000 },
          ],
          responseFields: [{ name: "orderId", type: "string", required: true }],
        },
      ],
    },
    {
      name: "orders-v2",
      format: "ir",
      operations: [
        {
          name: "POST /v1/orders",
          requestFields: [
            {
              name: "amountCents",
              type: "integer",
              required: true,
              min: breaking ? 500 : 50,
              max: breaking ? 50_000 : 250_000,
            },
          ],
          responseFields: breaking ? [] : [{ name: "orderId", type: "string", required: true }],
        },
      ],
    },
  );
}

function handleMeshVerify(a: Record<string, unknown>) {
  const targetRepo = typeof a.targetRepo === "string" ? a.targetRepo : "acme/checkout-web";
  const reg = buildFleetProofRegistry(
    [
      {
        repoId: "acme/core-ledger",
        org: "acme",
        commitSha: "c10a91f",
        contractDigest: meshSha256Hex("ledger-v2"),
        receiptDigest: meshSha256Hex("ledger-rcpt"),
      },
      {
        repoId: targetRepo,
        org: "acme",
        commitSha: "e91b77c",
        contractDigest: meshSha256Hex("checkout-v4"),
        receiptDigest: meshSha256Hex("checkout-rcpt"),
      },
    ],
    "mcp-mesh-seed",
  );
  const mesh = verifyFederatedMesh(
    reg,
    { [targetRepo]: ["acme/core-ledger"], "acme/core-ledger": [] },
    targetRepo,
  );
  const handoff = createProofCarryingA2AHandoff({
    taskId: "mcp-a2a-1",
    fromAgent: "coordinator",
    toAgent: "deployer",
    targetRepo,
    fleetMerkleRoot: reg.merkleRoot,
    payloadDigest: meshSha256Hex("deploy"),
    seed: "mcp-a2a-seed",
  });
  return {
    ...mesh,
    a2aHandoffVerified: verifyProofCarryingA2AHandoff(handoff, reg.merkleRoot).verified,
  };
}

export function buildV17McpHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_protocol_verify: handleProtocolVerify,
    shipwright_zk_prove: handleZkProve,
    shipwright_runtime_attest: handleRuntimeAttest,
    shipwright_contract_verify: handleContractVerify,
    shipwright_mesh_verify: handleMeshVerify,
  };
}
