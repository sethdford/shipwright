/**
 * Shipwright v17.0 (ADR-0042): MCP tool definitions for the 5 new Frontier Engines
 * (Distributed Protocol BMC, ZK Selective Disclosure, Continuous Runtime Attestation,
 * Formal API/Wire Contract Prover, and Federated Multi-Repo Proof Mesh).
 */
export function obj(props: Record<string, unknown>, required?: readonly string[]) {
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
      "Compile the bounded safety check of the lease or saga model to SMT-LIB2. Returns the obligation; it is not solved here.",
    inputSchema: obj(
      { protocol: { type: "string", enum: ["lease", "saga"] }, steps: { type: "number" } },
      ["protocol"],
    ),
  },
  {
    name: "shipwright_zk_prove",
    description:
      "Commit to your claims in a salted Merkle tree and disclose only the keys you name. The result is not sealed by a trusted key.",
    inputSchema: obj(
      {
        statementId: { type: "string" },
        claims: { type: "array", items: { type: "object" } },
        discloseKeys: { type: "array", items: { type: "string" } },
      },
      ["statementId", "claims", "discloseKeys"],
    ),
  },
  {
    name: "shipwright_runtime_attest",
    description:
      "Compare a snapshot of a running service (binary, config, schema, egress ports, latency) with its baseline.",
    inputSchema: obj({ baseline: { type: "object" }, snapshot: { type: "object" } }, [
      "baseline",
      "snapshot",
    ]),
  },
  {
    name: "shipwright_contract_verify",
    description:
      "Compare two versions of an OpenAPI, JSON Schema or Protobuf contract. The path decides the format.",
    inputSchema: obj(
      { path: { type: "string" }, baseText: { type: "string" }, headText: { type: "string" } },
      ["path", "baseText", "headText"],
    ),
  },
  {
    name: "shipwright_mesh_verify",
    description:
      "Check that a fleet proof registry is intact and covers every dependency of a repository. It does not check who made it.",
    inputSchema: obj(
      {
        registry: { type: "object" },
        dependencies: { type: "object" },
        targetRepo: { type: "string" },
      },
      ["registry", "dependencies", "targetRepo"],
    ),
  },
];
