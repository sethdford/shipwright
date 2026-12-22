/**
 * Shipwright v18.0 Pillar 4 (ADR-0043): Pure F1 Fail-Closed Schema & Domain Validator
 * for Assume-Guarantee Multi-Service Composition Topologies.
 */
export interface ServiceAssumes {
  readonly maxInboundRps: number;
  readonly minAuthLevel: number;
}

export interface ServiceGuarantees {
  readonly maxLatencyMs: number;
  readonly retryMultiplier: number;
  readonly maxOutboundRps: number;
  readonly authLevel: number;
}

export interface ServiceContract {
  readonly name: string;
  readonly assumes: ServiceAssumes;
  readonly guarantees: ServiceGuarantees;
}

export interface ServiceEdge {
  readonly from: string;
  readonly to: string;
  readonly callAmplification: number;
}

export interface CompositionTopology {
  readonly name: string;
  readonly endToEndSloMs: number;
  readonly maxRetryStormProduct: number;
  readonly services: readonly ServiceContract[];
  readonly edges: readonly ServiceEdge[];
}

function isNonNegIntOrFinite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function validateService(s: ServiceContract, seen: Set<string>, errors: string[]): void {
  if (!s || typeof s !== "object" || typeof s.name !== "string" || !s.name.trim()) {
    errors.push("Service entry must have a non-empty string name.");
    return;
  }
  if (seen.has(s.name)) {
    errors.push(`Duplicate service name '${s.name}'.`);
    return;
  }
  seen.add(s.name);
  if (
    !s.assumes ||
    typeof s.assumes !== "object" ||
    !s.guarantees ||
    typeof s.guarantees !== "object"
  ) {
    errors.push(`Service '${s.name}' missing assumes or guarantees contract.`);
    return;
  }
  if (
    !isNonNegIntOrFinite(s.assumes.maxInboundRps) ||
    !isNonNegIntOrFinite(s.assumes.minAuthLevel)
  ) {
    errors.push(`Service '${s.name}' has invalid assumes values (must be finite >= 0).`);
  }
  if (
    !isNonNegIntOrFinite(s.guarantees.maxLatencyMs) ||
    !isNonNegIntOrFinite(s.guarantees.maxOutboundRps) ||
    !isNonNegIntOrFinite(s.guarantees.authLevel)
  ) {
    errors.push(`Service '${s.name}' has invalid guarantees values (must be finite >= 0).`);
  }
  if (
    typeof s.guarantees.retryMultiplier !== "number" ||
    !Number.isFinite(s.guarantees.retryMultiplier) ||
    s.guarantees.retryMultiplier < 1
  ) {
    errors.push(`Service '${s.name}' retryMultiplier must be finite >= 1.`);
  }
}

function validateEdge(e: ServiceEdge, known: ReadonlySet<string>, errors: string[]): void {
  if (!e || typeof e !== "object" || typeof e.from !== "string" || typeof e.to !== "string") {
    errors.push("Edge entry must specify string from and to service names.");
    return;
  }
  if (!known.has(e.from) || !known.has(e.to)) {
    errors.push(`Edge ${e.from}->${e.to} references unknown service.`);
  }
  if (
    typeof e.callAmplification !== "number" ||
    !Number.isFinite(e.callAmplification) ||
    e.callAmplification < 1
  ) {
    errors.push(`Edge ${e.from}->${e.to} callAmplification must be finite >= 1.`);
  }
}

/** Validates a CompositionTopology fail-closed before static analysis or SMT compilation. */
export function validateCompositionTopology(topology: CompositionTopology): readonly string[] {
  const errors: string[] = [];
  if (!topology || typeof topology !== "object") {
    return ["Topology must be a JSON object."];
  }
  if (typeof topology.name !== "string" || !topology.name.trim()) {
    errors.push("Topology name must be a non-empty string.");
  }
  if (!isNonNegIntOrFinite(topology.endToEndSloMs)) {
    errors.push("endToEndSloMs must be a finite number >= 0.");
  }
  if (
    typeof topology.maxRetryStormProduct !== "number" ||
    !Number.isFinite(topology.maxRetryStormProduct) ||
    topology.maxRetryStormProduct < 1
  ) {
    errors.push("maxRetryStormProduct must be a finite number >= 1.");
  }
  if (!Array.isArray(topology.services) || topology.services.length === 0) {
    errors.push("Topology must declare at least one service.");
    return errors;
  }
  if (!Array.isArray(topology.edges)) {
    errors.push("Topology edges must be an array.");
    return errors;
  }
  const seen = new Set<string>();
  for (const s of topology.services) validateService(s, seen, errors);
  for (const e of topology.edges) validateEdge(e, seen, errors);
  return errors;
}
