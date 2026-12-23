/**
 * Shipwright v7.0 Zero-Human-Review Readiness & Proof-Carrying Change Scorecard Service.
 * Node 22 compatible (pure node:fs/node:path). Surfaces live telemetry for GET /api/frontier/v7.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let cachedPkgVersion: string | null = null;
function resolvePackageVersion(): string {
  if (cachedPkgVersion) return cachedPkgVersion;
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.length > 0) {
      cachedPkgVersion = parsed.version;
      return cachedPkgVersion;
    }
  } catch {
    // fallback below
  }
  return "7.0.1";
}

export interface V7PillarStatus {
  readonly id: string;
  readonly name: string;
  readonly command: string;
  readonly status: "available" | "active";
  readonly detail: string;
}

export interface V7ZeroReviewScorecard {
  readonly schema: 1;
  readonly version: string;
  readonly mode: "zero-human-code-review";
  readonly z3Theorems: number;
  readonly pccKernelMaxLoc: number;
  readonly pccGates: number;
  readonly recordedPccVerdicts: number;
  /** What was recorded on this machine; null when nothing was. */
  readonly autoMergeRatePct: number | null;
  readonly satisfixAvgCoveragePct: number | null;
  readonly shadowEquivalencePct: number | null;
  readonly canaryStagePct: number | null;
  readonly pillars: readonly V7PillarStatus[];
  readonly aiResearchEngines: readonly V7PillarStatus[];
}

function readJsonIfExists(filePath: string): Record<string, unknown> | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const V7_PILLAR_DEFS: ReadonlyArray<readonly [string, string, string]> = [
  ["P1_SPEC_COMPILER", "Intent-to-Formal-Spec Z3 Compiler", "shipwright spec compile --file <spec.md>"],
  ["P2_SATISFIX", "SatisFix 100% Requirement Traceability", "shipwright satisfix verify --spec <spec.json> --evidence <ev.json>"],
  ["P3_REVIEW_BY_EXCEPTION", "Spec-First Review-by-Exception Policy", "shipwright exception check --base main"],
  ["P4_SHADOW_TWIN", "Differential Production-Traffic Shadow Twin", "shipwright shadow replay --base-url <u1> --candidate-url <u2> --traces <f>"],
  ["P5_PCC_KERNEL", "<250-LOC Proof-Carrying Change Merge Kernel", "shipwright pcc verify --bundle <bundle.json>"],
  ["P6_PROGRESSIVE_CANARY", "Progressive Canary Rollout & Auto-Invariant Compiler", "shipwright canary evaluate --stage 1 --error-pct 0.1 --p99-ms 80 --samples 300"],
];

const AI_RESEARCH_V16_ENGINES: readonly V7PillarStatus[] = [
  {
    id: "R1_CERTIFIED_CASCADE",
    name: "CertifiedCascade Router (Track 48)",
    command: "shipwright model-route cascade --stage build --tier M --json",
    status: "available",
    detail: "Verifier-gated small->frontier cascade with exact Clopper-Pearson conformal UCB",
  },
  {
    id: "R2_AUTOSPEC_DIFF",
    name: "AutoSpec-Diff Semantic Weakening Prover (Track 39)",
    command: "shipwright spec diff --base <old.md> --head <new.md>",
    status: "available",
    detail: "Z3 QF_LIA implication checks (head ∧ ¬base) detecting silent spec weakening & binder flips",
  },
  {
    id: "R3_PROOFGLASS",
    name: "ProofGlass Transitive Taint Graph (Tracks 34 & 38)",
    command: "shipwright satisfix verify --spec <spec.json> --evidence <ev.json> --diff <patch>",
    status: "available",
    detail: "Multi-hop symbol call-graph taint propagation defeating stealth skip aliases & vacuous guards",
  },
  {
    id: "R4_PROOFSQUASH",
    name: "ProofSquash Review Blueprint Compiler (Track 40)",
    command: "shipwright exception blueprint --base main",
    status: "available",
    detail: "Dead-node slicing, single-use helper contraction & dominator cutset blueprints for human PRs",
  },
  {
    id: "R5_SPECGUARD_PRO_SARIF",
    name: "SpecGuard Pro Polyglot + SARIF 2.1.0 (v15.0)",
    command: "shipwright prove --polyglot <file> --sarif <out.sarif>",
    status: "available",
    detail: "Rust/C++/Solidity/Lean4/Rattle scanner + Z3 BitVec64 malloc wraparound + GitHub Code Scanning SARIF",
  },
];

function recorded(...values: readonly unknown[]): number | null {
  const found = values.find((value) => typeof value === "number" && Number.isFinite(value));
  return typeof found === "number" ? found : null;
}

const told = (value: number | null, words: string): string =>
  value === null ? "nothing recorded yet" : `${words} ${value}%`;

function buildV7Pillars(
  verdicts: number,
  coverage: number | null,
  equivalence: number | null,
  canaryStage: number | null,
): readonly V7PillarStatus[] {
  const rows: ReadonlyArray<readonly [string, boolean]> = [
    ["Relational & FSM REQ-NNN atoms + SMT-LIB2 with :produce-unsat-cores true", false],
    [`Requirement coverage: ${told(coverage, "average")}`, coverage !== null],
    ["Lists which changed files need a human reviewer", false],
    [`Behavioral equivalence: ${told(equivalence, "last replay")}`, equivalence !== null],
    [`8 merge gates, ${verdicts} verdict(s) recorded`, verdicts > 0],
    [`Staged rollout: ${told(canaryStage, "current stage")}`, canaryStage !== null],
  ];
  return V7_PILLAR_DEFS.map(([id, name, command], i) => ({
    id,
    name,
    command,
    status: rows[i]?.[1] ? "active" : "available",
    detail: rows[i]?.[0] ?? "",
  }));
}

export function loadV7ZeroReviewScorecard(home: string, version?: string): V7ZeroReviewScorecard {
  const swDir = join(home, ".shipwright");
  const pccState = readJsonIfExists(join(swDir, "pcc-latest.json"));
  const canaryState = readJsonIfExists(join(swDir, "canary-latest.json"));
  const shadowState = readJsonIfExists(join(swDir, "shadow-latest.json"));
  const recordedPccVerdicts = recorded(pccState?.recordedVerdicts) ?? 0;
  const satisfixAvgCoveragePct = recorded(pccState?.satisfixCoveragePct);
  const shadowEquivalencePct = recorded(shadowState?.equivalencePct);
  const canaryStagePct = recorded(canaryState?.nextStage, canaryState?.currentStage);
  return {
    schema: 1,
    version: version ?? resolvePackageVersion(),
    mode: "zero-human-code-review",
    z3Theorems: 6,
    pccKernelMaxLoc: 250,
    pccGates: 8,
    recordedPccVerdicts,
    autoMergeRatePct: recorded(pccState?.autoMergeRatePct),
    satisfixAvgCoveragePct,
    shadowEquivalencePct,
    canaryStagePct,
    pillars: buildV7Pillars(recordedPccVerdicts, satisfixAvgCoveragePct, shadowEquivalencePct, canaryStagePct),
    aiResearchEngines: AI_RESEARCH_V16_ENGINES,
  };
}
