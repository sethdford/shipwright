/**
 * Wave E3: AI Architect / Product Lead & Bidirectional Spec-Code Drift Detector.
 * Pure domain logic — decomposes high-level goals into codebase-grounded executable
 * spec DAGs with HITL spec-approval checkpoints, and detects unapproved drift between
 * locked specifications and actual git diffs.
 */

export interface SpecNode {
  readonly id: string;
  readonly title: string;
  readonly objective: string;
  readonly riskTier: 0 | 1 | 2;
  readonly hitlRequired: boolean;
  readonly targetPaths: readonly string[];
  readonly dependsOn: readonly string[];
  readonly acceptanceCriteria: readonly string[];
  readonly verificationGates: readonly string[];
}

export interface ExecutableSpecDag {
  readonly schema: 1;
  readonly goalId: string;
  readonly goal: string;
  readonly specFingerprint: string;
  readonly generatedAt: string;
  readonly hitlCheckpoints: readonly string[];
  readonly nodes: readonly SpecNode[];
  readonly approvedBy?: string;
  readonly approvedAt?: string;
}

export interface SpecDriftFinding {
  readonly kind: "unapproved_path" | "missing_target_path" | "unapproved_hitl_gate" | "spec_stale";
  readonly severity: "error" | "warn";
  readonly path?: string;
  readonly message: string;
}

export interface SpecDriftReport {
  readonly schema: 1;
  readonly goalId: string;
  readonly specFingerprint: string;
  readonly inSync: boolean;
  readonly changedPaths: readonly string[];
  readonly findings: readonly SpecDriftFinding[];
}

function fnv1a(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function tokenizeGoal(goal: string): string[] {
  const stop = new Set([
    "the",
    "and",
    "for",
    "with",
    "into",
    "from",
    "that",
    "this",
    "add",
    "build",
  ]);
  return goal
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
}

function matchRepoPaths(goal: string, repoFiles: readonly string[]): string[] {
  const tokens = tokenizeGoal(goal);
  const scored = repoFiles
    .map((path) => {
      const low = path.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (low.includes(tok)) score += 10;
      }
      if (low.startsWith("src/contexts/")) score += 2;
      return { path, score };
    })
    .filter((x) => x.score >= 10)
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 6)
    .map((x) => x.path);
  return scored.length > 0 ? scored : ["src/contexts/", "docs/adr/"];
}

function isHighRiskGoal(goal: string): boolean {
  return /\b(auth|security|billing|payment|migration|schema|delete|rollback|production|crypto|sigstore)\b/i.test(
    goal,
  );
}

function mkNode(
  id: string,
  title: string,
  objective: string,
  opts: {
    riskTier: 0 | 1 | 2;
    hitlRequired: boolean;
    targetPaths: readonly string[];
    dependsOn: readonly string[];
    acceptanceCriteria: readonly string[];
    verificationGates: readonly string[];
  },
): SpecNode {
  return { id, title, objective, ...opts };
}

function buildContractNode(goal: string, highRisk: boolean): SpecNode {
  return mkNode("spec-contract", "Architecture & spec contract", `Lock API & invariants: ${goal}`, {
    riskTier: highRisk ? 2 : 1,
    hitlRequired: highRisk,
    targetPaths: ["docs/architecture.md", "docs/adr/"],
    dependsOn: [],
    acceptanceCriteria: ["Ambiguities resolved via shipwright spec-check", "Failure modes locked"],
    verificationGates: ["shipwright spec-check"],
  });
}

function buildImplNode(goal: string, paths: readonly string[], highRisk: boolean): SpecNode {
  return mkNode("spec-impl", "Bounded domain & adapter work", `Implement grounded paths: ${goal}`, {
    riskTier: highRisk ? 2 : 0,
    hitlRequired: false,
    targetPaths: paths,
    dependsOn: ["spec-contract"],
    acceptanceCriteria: ["Pure domain under src/contexts/*/domain (F1)", "Zero F1-F12 regressions"],
    verificationGates: ["bun run typecheck", "bun run arch"],
  });
}

function buildProofNode(goal: string, paths: readonly string[]): SpecNode {
  return mkNode("spec-proof", "Formal & mutation proof", `Prove safety invariants: ${goal}`, {
    riskTier: 0,
    hitlRequired: false,
    targetPaths: paths,
    dependsOn: ["spec-impl"],
    acceptanceCriteria: ["Mutation kill >= 80%", "Z3 invariants proved & ProofReceipt signed"],
    verificationGates: [
      "shipwright prove --preset all",
      "shipwright mutate",
      "shipwright trust gate",
    ],
  });
}

function buildDagNodes(goal: string, matched: readonly string[], highRisk: boolean): SpecNode[] {
  const corePaths = matched.slice(0, 4);
  return [
    buildContractNode(goal, highRisk),
    buildImplNode(goal, corePaths, highRisk),
    buildProofNode(goal, corePaths),
  ];
}

export function planGoalDag(
  goal: string,
  repoFiles: readonly string[],
  nowIso: string,
): ExecutableSpecDag {
  const cleanGoal = goal.trim() || "Autonomous engineering objective";
  const matched = matchRepoPaths(cleanGoal, repoFiles);
  const highRisk = isHighRiskGoal(cleanGoal);
  const nodes = buildDagNodes(cleanGoal, matched, highRisk);
  const hitlCheckpoints = nodes.filter((n) => n.hitlRequired).map((n) => n.id);
  const nodeKeys = nodes.map((n) => `${n.id}:${n.targetPaths.join(",")}`).join(";");
  const fpSource = `${cleanGoal}|${nodeKeys}`;
  const versionHash = fnv1a(`${fpSource}:v1`);
  const specFingerprint = `spec-${fnv1a(fpSource)}-${versionHash}`;
  return {
    schema: 1,
    goalId: `goal-${fnv1a(cleanGoal)}`,
    goal: cleanGoal,
    specFingerprint,
    generatedAt: nowIso,
    hitlCheckpoints,
    nodes,
  };
}

export function approveSpecDag(
  dag: ExecutableSpecDag,
  actor: string,
  nowIso: string,
): ExecutableSpecDag {
  return { ...dag, approvedBy: actor.trim() || "human-reviewer", approvedAt: nowIso };
}

function pathAllowedBySpec(changed: string, declared: readonly string[]): boolean {
  for (const target of declared) {
    if (changed === target) return true;
    if (target.endsWith("/") && changed.startsWith(target)) return true;
    const dir = target.includes("/") ? target.slice(0, target.lastIndexOf("/") + 1) : "";
    if (dir && changed.startsWith(dir)) return true;
  }
  return false;
}

function collectPathFindings(
  changedPaths: readonly string[],
  declared: readonly string[],
  allowDocDrift: boolean,
): SpecDriftFinding[] {
  const out: SpecDriftFinding[] = [];
  for (const path of changedPaths) {
    if (allowDocDrift && (path.startsWith("docs/") || path.endsWith(".md"))) continue;
    if (!pathAllowedBySpec(path, declared)) {
      out.push({
        kind: "unapproved_path",
        severity: "error",
        path,
        message: `Changed file "${path}" falls outside locked spec blast radius (${declared.join(", ")})`,
      });
    }
  }
  const concrete = declared.filter((p) => !p.endsWith("/") && !p.startsWith("docs/"));
  if (
    changedPaths.length > 0 &&
    concrete.length > 0 &&
    !concrete.some((t) => changedPaths.includes(t))
  ) {
    out.push({
      kind: "missing_target_path",
      severity: "warn",
      message: `None of the primary spec target files (${concrete.join(", ")}) were updated`,
    });
  }
  return out;
}

export function detectSpecDrift(
  dag: ExecutableSpecDag,
  changedPaths: readonly string[],
  options: { readonly allowDocDrift?: boolean } = {},
): SpecDriftReport {
  const declared = [...new Set(dag.nodes.flatMap((n) => n.targetPaths))];
  const findings: SpecDriftFinding[] = [];
  if (dag.hitlCheckpoints.length > 0 && !dag.approvedBy) {
    findings.push({
      kind: "unapproved_hitl_gate",
      severity: "error",
      message: `HITL checkpoint(s) [${dag.hitlCheckpoints.join(", ")}] require spec approval before merge`,
    });
  }
  findings.push(...collectPathFindings(changedPaths, declared, Boolean(options.allowDocDrift)));
  return {
    schema: 1,
    goalId: dag.goalId,
    specFingerprint: dag.specFingerprint,
    inSync: !findings.some((f) => f.severity === "error"),
    changedPaths,
    findings,
  };
}
