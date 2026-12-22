/**
 * Shipwright v18.0 (ADR-0043): MCP tool definitions for the 4 new Deep-Frontier Engines
 * (RFC 6962 Transparency + Hardware Enclave Quote, Assume-Guarantee Multi-Service Compose,
 * Adversarial Chaos-to-Invariant Synthesizer, and Proof-Carrying Autopilot Receipt Verifier).
 */
function obj(props: Record<string, unknown>, required?: readonly string[]) {
  return {
    type: "object" as const,
    properties: props,
    ...(required && required.length > 0 ? { required } : {}),
  };
}

export const MCP_TOOLS_V18 = [
  {
    name: "shipwright_enclave_verify",
    description:
      "Check that an enclave quote is intact and has the measurement you expect. The hardware signature is not checked.",
    inputSchema: obj({ quote: { type: "object" }, measurement: { type: "string" } }, [
      "quote",
      "measurement",
    ]),
  },
  {
    name: "shipwright_compose_verify",
    description:
      "Verify multi-service Assume-Guarantee DAG contracts (SLO latency, auth monotonicity, retry-storm cap) & compile Z3 QF_LIA.",
    inputSchema: obj({
      topology: { type: "string", enum: ["safe", "retry_storm", "auth_downgrade"] },
    }),
  },
  {
    name: "shipwright_chaos_synthesize",
    description:
      "Inject deterministic chaos faults, shrink failing traces via ddmin, and synthesize Z3 QF_LIA regression guards.",
    inputSchema: obj({
      scenarioId: {
        type: "string",
        enum: [
          "stale_epoch_race",
          "clock_skew_lease_overlap",
          "corrupted_wal_frame",
          "rogue_mcp_exfil_sequence",
        ],
      },
    }),
  },
  {
    name: "shipwright_autopilot_verify",
    description:
      "Check that an autopilot receipt is intact and that all its stages passed. It does not check who made it.",
    inputSchema: obj({ receipt: { type: "object" } }, ["receipt"]),
  },
];
