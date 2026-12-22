/**
 * Shipwright v18.0 (ADR-0043): Pure in-process MCP handlers for the 4 new governed v18 tools
 * (`enclave`, `compose`, `chaos`, `autopilot`) — bringing Shipwright to 36 governed MCP tools.
 */
import { type AutopilotReceipt, verifyAutopilotReceipt } from "../../contexts/delivery";
import {
  complianceSha256Hex,
  type HardwareAttestationQuote,
  verifyBoundEnclaveQuote,
} from "../../contexts/governance";
import type { McpToolHandler } from "../../contexts/integrations";
import {
  AUTH_DOWNGRADE_TOPOLOGY,
  analyzeCompositionTopology,
  RETRY_STORM_TOPOLOGY,
  SAFE_PAYMENT_TOPOLOGY,
} from "../../contexts/orchestration";
import { CHAOS_SCENARIOS, synthesizeChaosRegression } from "../../contexts/quality";

/** These handlers have no keyring, so they check integrity and never vouch for who made the file. */
const NOT_SEALED = { sealedByTrustedKey: false, hardwareSignatureChecked: false };

function requireObject<T>(a: Record<string, unknown>, name: string): T {
  const v = a[name];
  if (!v || typeof v !== "object") throw new Error(`nothing was checked: "${name}" is required`);
  return v as T;
}

function handleEnclaveVerify(a: Record<string, unknown>) {
  const quote = requireObject<HardwareAttestationQuote>(a, "quote");
  if (typeof a.measurement !== "string") {
    throw new Error('nothing was checked: "measurement" is required');
  }
  const check = verifyBoundEnclaveQuote(quote, {
    allowedPlatforms: ["amd-sev-snp", "intel-tdx", "aws-nitro", "tpm2-pcr"],
    allowedMeasurements: [a.measurement],
    minTcbVersion: 1,
  });
  return { intact: check.verified, violations: check.violations, ...NOT_SEALED };
}

function handleComposeVerify(a: Record<string, unknown>) {
  const mode = typeof a.topology === "string" ? a.topology : "safe";
  const topo =
    mode === "retry_storm"
      ? RETRY_STORM_TOPOLOGY
      : mode === "auth_downgrade"
        ? AUTH_DOWNGRADE_TOPOLOGY
        : SAFE_PAYMENT_TOPOLOGY;
  const res = analyzeCompositionTopology(topo);
  return {
    topologyName: res.topologyName,
    acyclic: res.acyclic,
    worstCaseLatencyMs: res.worstCaseLatencyMs,
    maxRetryProduct: res.maxRetryProduct,
    sloSatisfied: res.sloSatisfied,
    retryStormSafe: res.retryStormSafe,
    edgeViolations: res.edgeViolations,
    smtLines: res.smt2.split("\n").length,
  };
}

function handleChaosSynthesize(a: Record<string, unknown>) {
  const wanted = typeof a.scenarioId === "string" ? a.scenarioId : undefined;
  const list = wanted ? CHAOS_SCENARIOS.filter((s) => s.id === wanted) : CHAOS_SCENARIOS;
  const synthesized = list.map((s) => {
    const r = synthesizeChaosRegression(s);
    return {
      scenarioId: r.scenarioId,
      initialTraceLength: r.initialTraceLength,
      minimalTraceLength: r.minimalTraceLength,
      invariantName: r.invariantName,
      guardTsExpression: r.guardTsExpression,
    };
  });
  return { count: synthesized.length, synthesized };
}

function handleAutopilotVerify(a: Record<string, unknown>) {
  const receipt = requireObject<AutopilotReceipt>(a, "receipt");
  const check = verifyAutopilotReceipt(receipt, complianceSha256Hex);
  return { intact: check.verified, violations: check.violations, sealedByTrustedKey: false };
}

export function buildV18McpHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_enclave_verify: handleEnclaveVerify,
    shipwright_compose_verify: handleComposeVerify,
    shipwright_chaos_synthesize: handleChaosSynthesize,
    shipwright_autopilot_verify: handleAutopilotVerify,
  };
}
