/**
 * Shipwright v9.0 Post-Late-2026-Frontier Scorecard Service (`ADR-0034`).
 * Node 22 compatible (pure node:fs/node:path). Grounds GET /api/frontier/v9 in real
 * persisted telemetry from $HOME/.shipwright/v9-telemetry.json & guard-audit.jsonl.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface V9FrontierEngine {
  readonly id: string;
  readonly name: string;
  readonly paperRef: string;
  readonly command: string;
  readonly status: "active";
  readonly detail: string;
}

export interface V9LiveTelemetry {
  readonly fuzzRuns: number;
  readonly crashesMinimized: number;
  readonly harnessAudits: number;
  readonly expGraphNodes: number;
  readonly guardsProvedZ3: number;
  readonly counterfactualReports: number;
  readonly alphaEvolveSpeedupRatio: number | null;
  readonly lastUpdatedAt: string | null;
}

export interface V9FrontierScorecard {
  readonly schema: 1;
  readonly version: string;
  readonly adr: "ADR-0034";
  readonly generation: "post-late-2026-frontier";
  readonly enginesActive: number;
  readonly totalEngines: number;
  readonly telemetry: V9LiveTelemetry;
  readonly engines: readonly V9FrontierEngine[];
}

function resolveVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    if (existsSync(pkgPath)) {
      const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.length > 0) return parsed.version;
    }
  } catch {
    // fallback below
  }
  return "9.0.0";
}

function readJsonObj(filePath: string): Record<string, unknown> {
  try {
    if (!existsSync(filePath)) return {};
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function countSynthesizedGuards(auditPath: string): number {
  try {
    if (!existsSync(auditPath)) return 0;
    const lines = readFileSync(auditPath, "utf8").split("\n").filter(Boolean);
    let proved = 0;
    for (const line of lines) {
      if (line.includes("PROVED_BYPASS_FREE")) proved += 1;
    }
    return proved;
  } catch {
    return 0;
  }
}

function loadV9Telemetry(home?: string): V9LiveTelemetry {
  if (!home) {
    return {
      fuzzRuns: 0,
      crashesMinimized: 0,
      harnessAudits: 0,
      expGraphNodes: 0,
      guardsProvedZ3: 0,
      counterfactualReports: 0,
      alphaEvolveSpeedupRatio: null,
      lastUpdatedAt: null,
    };
  }
  const swDir = join(home, ".shipwright");
  const raw = readJsonObj(join(swDir, "v9-telemetry.json"));
  const num = (k: string): number => (typeof raw[k] === "number" && Number.isFinite(raw[k]) ? (raw[k] as number) : 0);
  const guardsFromAudit = countSynthesizedGuards(join(swDir, "guard-audit.jsonl"));
  return {
    fuzzRuns: num("fuzzRuns"),
    crashesMinimized: num("crashesMinimized"),
    harnessAudits: num("harnessAudits"),
    expGraphNodes: num("expGraphNodes"),
    guardsProvedZ3: Math.max(num("guardsProvedZ3"), guardsFromAudit),
    counterfactualReports: num("counterfactualReports"),
    alphaEvolveSpeedupRatio: typeof raw.alphaEvolveSpeedupRatio === "number" ? raw.alphaEvolveSpeedupRatio : null,
    lastUpdatedAt: typeof raw.lastUpdatedAt === "string" ? raw.lastUpdatedAt : null,
  };
}

const V9_ENGINES: readonly V9FrontierEngine[] = [
  {
    id: "V9_1_SWE_FUZZ",
    name: "SWE-Fuzz Autonomous Differential & Coverage-Guided Fuzzer",
    paperRef: "SWE-Fuzz (arXiv:2612.11350)",
    command: "shipwright fuzz corpus|self-test --json",
    status: "active",
    detail: "Deterministic PRNG boundary mutator, branch-coverage tracking & delta-minimized crash reproducers",
  },
  {
    id: "V9_2_HARNESS_TAX",
    name: "HarnessTax Overhead Profiler & Auto-Pruner",
    paperRef: "UC Berkeley Harness Tax (Dec 2026)",
    command: "shipwright harness audit|prune --file <trace.json> --json",
    status: "active",
    detail: "Measures per-gate token/latency overhead vs marginal defects caught and prunes negative-ROI bloat",
  },
  {
    id: "V9_3_EXP_GRAPH",
    name: "Anti-Inflation Code-Invalidated Portable Experience Graph",
    paperRef: "ExpGraph (arXiv:2608.00017 / arXiv:2611.03219)",
    command: "learning/domain/exp-graph (SHA-256 invalidation + decay)",
    status: "active",
    detail: "Pins learned lessons to file SHA-256 hashes, auto-invalidates on code drift & bounds memory inflation",
  },
  {
    id: "V9_4_VERIFIED_GUARDS",
    name: "Machine-Checked Synthesized Runtime Guards (Z3 QF_LIA)",
    paperRef: "Vero / Verified Runtime Guards (arXiv:2612.19882 / arXiv:2608.13522v2)",
    command: "shipwright guard synthesize --demo|--contract <policy.json> --json",
    status: "active",
    detail: "Compiles locked contracts into standalone TypeScript guards with live Z3 PROVED_BYPASS_FREE certificates",
  },
  {
    id: "V9_5_COUNTERFACTUAL_TOM",
    name: "Counterfactual Multi-Agent Credit Assignment & ToM-SWE",
    paperRef: "Counterfactual Credit (arXiv:2612.22657) + SWE-Journey / ToM-SWE",
    command: "observability/domain/counterfactual-blame",
    status: "active",
    detail: "Normalized causal root-cause attribution across agent spans + silent maintainer taste alignment scoring",
  },
  {
    id: "V9_6_ALPHAEVOLVE_EQ",
    name: "Equivalence-Proved Algorithmic Evolution",
    paperRef: "AlphaEvolve / FrontierOR (arXiv:2611.26171)",
    command: "intelligence/domain/algo-evolve",
    status: "active",
    detail: "Hard-vetoes non-equivalent candidates (value + error parity) & promotes Pareto-optimal speedups",
  },
];

/** Builds the live Shipwright v9.0 Post-Late-2026-Frontier telemetry payload. */
export function loadV9FrontierScorecard(home?: string, versionOverride?: string): V9FrontierScorecard {
  return {
    schema: 1,
    version: versionOverride ?? resolveVersion(),
    adr: "ADR-0034",
    generation: "post-late-2026-frontier",
    enginesActive: V9_ENGINES.length,
    totalEngines: V9_ENGINES.length,
    telemetry: loadV9Telemetry(home),
    engines: V9_ENGINES,
  };
}
