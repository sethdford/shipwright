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
      "Verify RFC 6962 transparency log inclusion/consistency proofs and hardware enclave quotes (SEV-SNP/TDX/Nitro/TPM2).",
    inputSchema: obj({
      platform: { type: "string", enum: ["amd-sev-snp", "intel-tdx", "aws-nitro", "tpm2-pcr"] },
      debugDisabled: { type: "boolean" },
    }),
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
      "Verify a closed-loop Proof-Carrying Autopilot receipt binding shadow-DB, runtime drift, F10 rollback, RFC 6962, and ZK conservation.",
    inputSchema: obj({ service: { type: "string" } }),
  },
];
