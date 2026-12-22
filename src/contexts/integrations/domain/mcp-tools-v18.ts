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
      "Check the service topology you pass (latency SLO, auth levels, capacity, retry storms) and return the Z3 obligation for it.",
    inputSchema: obj(
      {
        topology: {
          type: "object",
          description:
            "{name, endToEndSloMs, maxRetryStormProduct, services: [{name, assumes: {maxInboundRps, minAuthLevel}, guarantees: {maxLatencyMs, retryMultiplier, maxOutboundRps, authLevel}}], edges: [{from, to, callAmplification}]}",
        },
      },
      ["topology"],
    ),
  },
  {
    name: "shipwright_chaos_synthesize",
    description:
      "Shrink the traces of four built-in fault models (ddmin) and return the guard that stops each. It does not read or test your code.",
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
