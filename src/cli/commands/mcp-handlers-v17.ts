/** In-process MCP handlers for the 5 v17 tools (ADR-0042, ADR-0045). */
import { createZkDisclosureProof, verifyZkDisclosureProof } from "../../contexts/governance";
import {
  type FleetProofRegistry,
  type McpToolHandler,
  verifyFederatedMesh,
} from "../../contexts/integrations";
import {
  evaluateRuntimeDrift,
  type LiveRuntimeSnapshot,
  type RuntimeBaseline,
} from "../../contexts/orchestration";
import {
  auditContractEvolution,
  compileProtocolSafetyBmc,
  DISTRIBUTED_SAGA_PROTOCOL,
  parseServiceContractText,
  SHIPWRIGHT_FENCED_LEASE_PROTOCOL,
} from "../../contexts/quality";
import { type McpArgs, needList, needObject, needText } from "./mcp-args";

/** These handlers cannot start Z3, so they return the obligation and say that nobody solved it. */
const NOT_SOLVED = "not solved here: run the smt2 through z3, `unsat` means the property holds";

function handleProtocolCompile(a: McpArgs) {
  const builtin = { lease: SHIPWRIGHT_FENCED_LEASE_PROTOCOL, saga: DISTRIBUTED_SAGA_PROTOCOL };
  const base = a.protocol === "lease" || a.protocol === "saga" ? builtin[a.protocol] : null;
  if (!base) throw new Error('"protocol" must be "lease" or "saga"');
  const steps = typeof a.steps === "number" ? Math.max(1, Math.min(12, Math.trunc(a.steps))) : 6;
  const compiled = compileProtocolSafetyBmc({ ...base, steps });
  return {
    protocol: base.name,
    compiled: compiled.valid,
    proof: NOT_SOLVED,
    steps: compiled.steps,
    smt2: compiled.smt2,
  };
}

function handleZkProve(a: McpArgs) {
  const claims = needList<{ key: string; value: string; confidential?: boolean }>(a, "claims");
  const discloseKeys = needList<string>(a, "discloseKeys");
  const hidden = claims.find((c) => c.confidential && discloseKeys.includes(c.key));
  if (hidden) throw new Error(`"${hidden.key}" is confidential and cannot be disclosed`);
  const proof = createZkDisclosureProof({
    statementId: needText(a, "statementId"),
    claims,
    discloseKeys,
    witnessSeed: `${globalThis.crypto.randomUUID()}${globalThis.crypto.randomUUID()}`,
  });
  const verified = verifyZkDisclosureProof(proof);
  return {
    intact: verified.verified,
    sealedByTrustedKey: false,
    disclosedCount: verified.disclosedCount,
    redactedLeafCount: verified.redactedLeafCount,
    proof,
  };
}

function handleRuntimeAttest(a: McpArgs) {
  const drift = evaluateRuntimeDrift(
    needObject<RuntimeBaseline>(a, "baseline"),
    needObject<LiveRuntimeSnapshot>(a, "snapshot"),
  );
  return { ...drift, rollbackProof: NOT_SOLVED };
}

function handleContractVerify(a: McpArgs) {
  const path = needText(a, "path");
  const base = parseServiceContractText(path, needText(a, "baseText"));
  const head = parseServiceContractText(path, needText(a, "headText"));
  if (!base || !head) throw new Error("cannot parse baseText or headText");
  if (!base.operations.some((o) => o.requestFields.length + o.responseFields.length > 0)) {
    throw new Error("nothing was checked: no fields found in baseText");
  }
  return { ...auditContractEvolution(base, head), rangeProof: NOT_SOLVED };
}

function handleMeshVerify(a: McpArgs) {
  const mesh = verifyFederatedMesh(
    needObject<FleetProofRegistry>(a, "registry"),
    needObject<Record<string, readonly string[]>>(a, "dependencies"),
    needText(a, "targetRepo"),
  );
  const { verified, ...rest } = mesh;
  return { ...rest, intact: verified, sealedByTrustedKey: false };
}

export function buildV17McpHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_protocol_verify: handleProtocolCompile,
    shipwright_zk_prove: handleZkProve,
    shipwright_runtime_attest: handleRuntimeAttest,
    shipwright_contract_verify: handleContractVerify,
    shipwright_mesh_verify: handleMeshVerify,
  };
}
