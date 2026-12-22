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
import { analyzeCompositionTopology, type CompositionTopology } from "../../contexts/orchestration";
import { CHAOS_SCENARIOS, synthesizeChaosRegression } from "../../contexts/quality";
import { type McpArgs, needList, needObject, needText } from "./mcp-args";

/** These handlers have no keyring, so they check integrity and never vouch for who made the file. */
const NOT_SEALED = { sealedByTrustedKey: false, hardwareSignatureChecked: false };

function handleEnclaveVerify(a: McpArgs) {
  const quote = needObject<HardwareAttestationQuote>(a, "quote");
  const check = verifyBoundEnclaveQuote(quote, {
    allowedPlatforms: ["amd-sev-snp", "intel-tdx", "aws-nitro", "tpm2-pcr"],
    allowedMeasurements: [needText(a, "measurement")],
    minTcbVersion: 1,
  });
  return { intact: check.verified, violations: check.violations, ...NOT_SEALED };
}

function handleComposeVerify(a: McpArgs) {
  const topology = needObject<CompositionTopology>(a, "topology");
  needList(topology as unknown as McpArgs, "services");
  needList(topology as unknown as McpArgs, "edges");
  const { smt2, ...res } = analyzeCompositionTopology(topology);
  const passed =
    res.acyclic && res.edgeViolations.length === 0 && res.sloSatisfied && res.retryStormSafe;
  return { passed, ...res, method: "computed over every path, not solved with Z3 here", smt2 };
}

function handleChaosSynthesize(a: McpArgs) {
  const wanted = typeof a.scenarioId === "string" ? a.scenarioId : undefined;
  // These four faults are models of known races. They do not read the caller's code.
  const list = wanted ? CHAOS_SCENARIOS.filter((s) => s.id === wanted) : CHAOS_SCENARIOS;
  if (list.length === 0) throw new Error(`unknown scenario "${wanted}"`);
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
  return { sampleData: true, count: synthesized.length, synthesized };
}

function handleAutopilotVerify(a: McpArgs) {
  const receipt = needObject<AutopilotReceipt>(a, "receipt");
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
