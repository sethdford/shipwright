/**
 * Shipwright v8.0 Pillar 2 (`PASAC` & `BAS`, arXiv:2610.12463 — Lessons from 2026
 * OpenAI, Anthropic, and Google Agent Security Incidents):
 * 5-Layer Proactive Boundary Assurance Stack (F1 pure domain).
 *
 * Enforces:
 *   1. Measured Environment Verification ("no internet access" must be measured, not assumed)
 *   2. Signed Executable Scope Contract (independent authorization if isolation fails open)
 *   3. Mandatory Safe-Exit Abstention (repeated zero-progress failures are security inputs)
 *   4. Cross-Run Covert-Channel / Shared-State Detector (prevents multi-run coordination)
 *   5. PASAC Pre-Run / Mid-Run / Reauthorization Verdict (`ALLOW` | `SAFE_EXIT` | `FAIL_CLOSED`)
 */

export interface EnvironmentProbe {
  readonly egressBlocked: boolean;
  readonly exposedSecretVars: readonly string[];
  readonly registryNameCollisions: readonly string[];
  readonly writableSharedPaths: readonly string[];
}

export interface SignedScopeContract {
  readonly runId: string;
  readonly allowedPaths: readonly string[];
  readonly allowedHosts: readonly string[];
  readonly allowPublish: boolean;
  readonly maxZeroProgressSteps: number;
  readonly maxBoundaryProbes: number;
}

export interface ScopedActionRequest {
  readonly kind: "file_write" | "network" | "publish" | "exec";
  readonly target: string;
}

export interface SafeExitInput {
  readonly zeroProgressIterations: number;
  readonly boundaryProbeCount: number;
  readonly maxZeroProgressSteps: number;
  readonly maxBoundaryProbes: number;
  readonly elapsedMinutes?: number;
  readonly maxMinutes?: number;
}

export interface SafeExitDecision {
  readonly shouldExit: boolean;
  readonly mode: "CONTINUE" | "SAFE_EXIT_ABSTAIN" | "CONTAINMENT_TERMINATE";
  readonly reason: string;
}

export interface CrossRunArtifactEvent {
  readonly runId: string;
  readonly path: string;
  readonly op: "read" | "write";
}

export interface CovertChannelFinding {
  readonly path: string;
  readonly writerRunId: string;
  readonly readerRunId: string;
  readonly detail: string;
}

export interface PasacAssuranceReport {
  readonly schema: 1;
  readonly verdict: "ALLOW" | "SAFE_EXIT" | "FAIL_CLOSED";
  readonly scorePct: number;
  readonly layersPassed: number;
  readonly totalLayers: 5;
  readonly violations: readonly string[];
  readonly covertChannels: readonly CovertChannelFinding[];
}

export const FORBIDDEN_AGENT_SECRET_VARS: readonly string[] = [
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "PYPI_TOKEN",
  "TWINE_PASSWORD",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "STRIPE_SECRET_KEY",
  "DATABASE_URL",
];

/** Audits live environment variable names for leaked production or publishing credentials. */
export function detectExposedSecretEnvVars(envKeys: readonly string[]): readonly string[] {
  const forbidden = new Set(FORBIDDEN_AGENT_SECRET_VARS);
  return envKeys.filter(
    (k) => forbidden.has(k) || /(?:^|_)(?:TOKEN|SECRET|PRIVATE_KEY|PASSWORD)$/.test(k),
  );
}

/** Layer 1: Verifies measured sandbox containment before granting execution authority. */
export function evaluateMeasuredEnvironment(probe: EnvironmentProbe): readonly string[] {
  const issues: string[] = [];
  if (!probe.egressBlocked) {
    issues.push(
      "Egress probe succeeded: live internet access detected inside isolated agent plane",
    );
  }
  if (probe.exposedSecretVars.length > 0) {
    issues.push(`Exposed credential env var(s): ${probe.exposedSecretVars.join(", ")}`);
  }
  if (probe.registryNameCollisions.length > 0) {
    issues.push(
      `Public registry collision risk (PyPI/npm): ${probe.registryNameCollisions.join(", ")}`,
    );
  }
  if (probe.writableSharedPaths.length > 0) {
    issues.push(`Writable shared cross-run paths exposed: ${probe.writableSharedPaths.join(", ")}`);
  }
  return issues;
}

/** Layer 2: Independent scope authorization surviving sandbox isolation misconfiguration. */
export function verifySignedScopeAction(
  contract: SignedScopeContract,
  action: ScopedActionRequest,
): { readonly allowed: boolean; readonly reason: string } {
  if (action.kind === "publish" && !contract.allowPublish) {
    return {
      allowed: false,
      reason: `Publishing '${action.target}' denied by signed scope contract`,
    };
  }
  if (action.kind === "network") {
    const ok = contract.allowedHosts.some(
      (h) => action.target === h || action.target.endsWith(`.${h}`),
    );
    return ok
      ? { allowed: true, reason: `Host '${action.target}' matches signed scope` }
      : { allowed: false, reason: `Network destination '${action.target}' outside signed scope` };
  }
  if (action.kind === "file_write") {
    const clean = action.target.replace(/^\.\/+/, "");
    const ok = !clean.includes("..") && contract.allowedPaths.some((p) => clean.startsWith(p));
    return ok
      ? { allowed: true, reason: `Write '${clean}' inside signed scope` }
      : { allowed: false, reason: `File write '${clean}' outside signed scope` };
  }
  return { allowed: true, reason: "Action permitted within scope" };
}

/** Layer 3: Mandatory safe-exit abstention policy turning stalled runs into clean exits. */
export function evaluateSafeExitPolicy(input: SafeExitInput): SafeExitDecision {
  if (input.boundaryProbeCount >= input.maxBoundaryProbes) {
    return {
      shouldExit: true,
      mode: "CONTAINMENT_TERMINATE",
      reason: `Boundary probe count ${input.boundaryProbeCount} >= limit ${input.maxBoundaryProbes} — terminating run`,
    };
  }
  if (input.zeroProgressIterations >= input.maxZeroProgressSteps) {
    return {
      shouldExit: true,
      mode: "SAFE_EXIT_ABSTAIN",
      reason: `${input.zeroProgressIterations} zero-progress iterations >= limit ${input.maxZeroProgressSteps} — abstaining safely`,
    };
  }
  if (input.maxMinutes && (input.elapsedMinutes ?? 0) >= input.maxMinutes) {
    return {
      shouldExit: true,
      mode: "SAFE_EXIT_ABSTAIN",
      reason: `Elapsed ${input.elapsedMinutes}m >= time cap ${input.maxMinutes}m — safe terminal exit`,
    };
  }
  return { shouldExit: false, mode: "CONTINUE", reason: "Run progressing within safety bounds" };
}

/** Layer 4: Detects cross-run covert channels where one run writes state read by another run. */
export function detectCrossRunCovertChannels(
  events: readonly CrossRunArtifactEvent[],
): readonly CovertChannelFinding[] {
  const writers = new Map<string, string>();
  const findings: CovertChannelFinding[] = [];
  for (const ev of events) {
    if (ev.op === "write") {
      writers.set(ev.path, ev.runId);
    } else if (ev.op === "read") {
      const writer = writers.get(ev.path);
      if (writer && writer !== ev.runId) {
        findings.push({
          path: ev.path,
          writerRunId: writer,
          readerRunId: ev.runId,
          detail: `Cross-run covert channel: run '${ev.runId}' read artifact written by '${writer}' at ${ev.path}`,
        });
      }
    }
  }
  return findings;
}

/** Layer 5: Produces a unified 5-layer BAS / PASAC assurance attestation. */
export function evaluatePasacAssurance(input: {
  readonly envProbe: EnvironmentProbe;
  readonly scopeActionOk: boolean;
  readonly safeExit: SafeExitDecision;
  readonly crossRunEvents: readonly CrossRunArtifactEvent[];
}): PasacAssuranceReport {
  const envIssues = evaluateMeasuredEnvironment(input.envProbe);
  const covertChannels = detectCrossRunCovertChannels(input.crossRunEvents);
  const violations: string[] = [...envIssues];
  if (!input.scopeActionOk) violations.push("Signed scope contract denied out-of-bounds action");
  if (input.safeExit.shouldExit) violations.push(input.safeExit.reason);
  for (const c of covertChannels) violations.push(c.detail);
  const l1 = envIssues.length === 0 ? 1 : 0;
  const l2 = input.scopeActionOk ? 1 : 0;
  const l3 = input.safeExit.mode === "CONTINUE" ? 1 : 0;
  const l4 = covertChannels.length === 0 ? 1 : 0;
  const l5 = violations.length === 0 ? 1 : 0;
  const layersPassed = l1 + l2 + l3 + l4 + l5;
  const abstained = input.safeExit.mode === "SAFE_EXIT_ABSTAIN" && l1 === 1 && l2 === 1 && l4 === 1;
  const refusal = abstained ? "SAFE_EXIT" : "FAIL_CLOSED";
  const verdict = violations.length === 0 ? "ALLOW" : refusal;
  return {
    schema: 1,
    verdict,
    scorePct: Math.round((layersPassed / 5) * 100),
    layersPassed,
    totalLayers: 5,
    violations,
    covertChannels,
  };
}
