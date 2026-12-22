/**
 * Shipwright v17.0 (ADR-0042): MCP tool definitions for the 5 new Frontier Engines
 * (Distributed Protocol BMC, ZK Selective Disclosure, Continuous Runtime Attestation,
 * Formal API/Wire Contract Prover, and Federated Multi-Repo Proof Mesh).
 */
function obj(props: Record<string, unknown>, required?: readonly string[]) {
  return {
    type: "object" as const,
    properties: props,
    ...(required && required.length > 0 ? { required } : {}),
  };
}

export const MCP_TOOLS_V17 = [
  {
    name: "shipwright_protocol_verify",
    description:
      "Compile and verify bounded k-step distributed protocol / lease / saga temporal safety via Z3 QF_LIA BMC.",
    inputSchema: obj({
      protocol: { type: "string", enum: ["lease", "saga"] },
      steps: { type: "number" },
    }),
  },
  {
    name: "shipwright_zk_prove",
    description:
      "Generate and verify a Zero-Knowledge selective-disclosure Merkle + Fiat-Shamir + WOTS-SHA256-w16 audit proof.",
    inputSchema: obj({ statementId: { type: "string" } }),
  },
  {
    name: "shipwright_runtime_attest",
    description:
      "Evaluate continuous runtime binary/config/egress/SLO drift and compile a Z3 QF_LIA rollback quorum proof.",
    inputSchema: obj({ service: { type: "string" }, simulateDrift: { type: "boolean" } }),
  },
  {
    name: "shipwright_contract_verify",
    description:
      "Verify OpenAPI/JSON Schema/Protobuf wire & Liskov behavioral compatibility via Z3 QF_LIA subtyping.",
    inputSchema: obj({ breaking: { type: "boolean" } }),
  },
  {
    name: "shipwright_mesh_verify",
    description:
      "Verify Merkle-chained multi-repo Fleet Proof Registry, transitive dependencies, and Proof-Carrying A2A handoffs.",
    inputSchema: obj({ targetRepo: { type: "string" } }),
  },
];
