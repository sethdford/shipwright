import { byCodeUnit } from "../../../shared/kernel/order";

/** Pure domain logic for `shipwright architecture` (F1 — no I/O). */

export interface ArchitectureModel {
  readonly layers: readonly string[];
  readonly patterns: readonly string[];
  readonly conventions: readonly string[];
  readonly dependencies: readonly string[];
  readonly built_at: string;
  readonly repo_hash: string;
}

export interface ArchitectureViolation {
  readonly violation: string;
  readonly severity: "critical" | "high" | "medium" | "low";
  readonly pattern_broken: string;
  readonly suggestion: string;
}

export interface RepoSnapshot {
  readonly files: readonly string[];
  readonly manifestName: string | null;
  readonly manifestText: string | null;
  readonly readmeText: string | null;
}

export type ArchitectureAction =
  | { readonly kind: "build"; readonly repoRoot?: string }
  | { readonly kind: "validate"; readonly diff: string; readonly modelFile?: string }
  | { readonly kind: "evolve"; readonly modelFile?: string; readonly summary: string }
  | { readonly kind: "help" }
  | { readonly kind: "unknown"; readonly subcommand: string };

export function parseArchitectureArgs(args: readonly string[]): ArchitectureAction {
  const [sub = "help", ...rest] = args;
  if (sub === "help" || sub === "--help" || sub === "-h") return { kind: "help" };
  if (sub === "build") return { kind: "build", repoRoot: rest[0] || undefined };
  if (sub === "validate") {
    return { kind: "validate", diff: rest[0] ?? "", modelFile: rest[1] || undefined };
  }
  if (sub === "evolve") {
    return { kind: "evolve", modelFile: rest[0] || undefined, summary: rest[1] ?? "" };
  }
  return { kind: "unknown", subcommand: sub };
}

function extractDependencies(manifestName: string | null, manifestText: string | null): string[] {
  if (!manifestName || !manifestText) return [];
  if (manifestName === "package.json") {
    try {
      const pkg = JSON.parse(manifestText) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      return [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]
        .slice(0, 20)
        .sort(byCodeUnit);
    } catch {
      return [];
    }
  }
  return [manifestName];
}

export function inferArchitectureModel(
  snapshot: RepoSnapshot,
  repoHash: string,
  builtAt: string,
): ArchitectureModel {
  const topDirs = new Set<string>();
  const exts = new Set<string>();
  for (const rel of snapshot.files) {
    const clean = rel.replace(/^\.?\//, "");
    const first = clean.split("/")[0];
    if (first && clean.includes("/")) topDirs.add(first);
    const dot = clean.lastIndexOf(".");
    if (dot >= 0) exts.add(clean.slice(dot + 1));
  }
  const layers = topDirs.size > 0 ? Array.from(topDirs).sort(byCodeUnit) : ["core"];
  const patterns: string[] = [];
  if (snapshot.files.some((f) => f.includes("/domain/") || f.includes("/application/"))) {
    patterns.push("ports-and-adapters");
  }
  if (snapshot.files.some((f) => f.includes("pipeline"))) patterns.push("pipeline");
  if (patterns.length === 0) patterns.push("modular");
  const conventions: string[] = [];
  if (exts.has("ts")) conventions.push("typescript-strict");
  if (exts.has("sh")) conventions.push("bash3.2");
  if (conventions.length === 0) conventions.push("standard");

  return {
    layers,
    patterns,
    conventions,
    dependencies: extractDependencies(snapshot.manifestName, snapshot.manifestText),
    built_at: builtAt,
    repo_hash: repoHash,
  };
}

export function validateDiffAgainstModel(
  diff: string,
  model: ArchitectureModel,
): ArchitectureViolation[] {
  const violations: ArchitectureViolation[] = [];
  const hasDomainPattern = model.patterns.includes("ports-and-adapters");
  if (hasDomainPattern && /^\+\s*import\s[^\n]*["']node:(fs|child_process)["']/m.test(diff)) {
    if (/a\/src\/contexts\/[^/]+\/domain\//.test(diff)) {
      violations.push({
        violation: "Domain layer imports Node I/O built-in",
        severity: "critical",
        pattern_broken: "ports-and-adapters",
        suggestion: "Move I/O behind a port interface implemented in src/adapters/.",
      });
    }
  }
  if (model.conventions.includes("bash3.2") && /^\+\s*declare\s+-A\b/m.test(diff)) {
    violations.push({
      violation: "Bash 4 associative array (declare -A) violates bash 3.2 compatibility",
      severity: "high",
      pattern_broken: "bash3.2",
      suggestion: "Use parallel indexed arrays or jq instead of declare -A.",
    });
  }
  return violations;
}

export function evolveArchitectureModel(
  current: ArchitectureModel,
  changesSummary: string,
  nowIso: string,
): { readonly evolved: boolean; readonly updated?: ArchitectureModel } {
  const lower = changesSummary.toLowerCase();
  const layers = new Set(current.layers);
  const patterns = new Set(current.patterns);
  const layerMatch = /\blayer[:\s]+([a-z0-9_-]+)/.exec(lower);
  if (layerMatch?.[1]) layers.add(layerMatch[1]);
  const patternMatch = /\bpattern[:\s]+([a-z0-9_-]+)/.exec(lower);
  if (patternMatch?.[1]) patterns.add(patternMatch[1]);
  if (layers.size === current.layers.length && patterns.size === current.patterns.length) {
    return { evolved: false };
  }
  return {
    evolved: true,
    updated: {
      ...current,
      layers: Array.from(layers).sort(byCodeUnit),
      patterns: Array.from(patterns).sort(byCodeUnit),
      built_at: nowIso,
    },
  };
}

export function renderArchitectureHelp(version: string): string {
  return [
    "",
    `  Shipwright Architecture  v${version}`,
    "  ══════════════════════════════════════════",
    "",
    "  USAGE",
    "    shipwright architecture <command> [options]",
    "",
    "  COMMANDS",
    "    build     [repo_root]                   Build architecture model",
    "    validate  <diff> [model_file]           Validate changes against model",
    "    evolve   [model_file] <changes_summary> Evolve model with new patterns",
    "    help                                    Show this help",
    "",
    "  CONFIGURATION",
    "    Feature flag:  intelligence.architecture_enabled in daemon-config.json",
    "    Model stored:  ~/.shipwright/memory/<repo-hash>/architecture.json",
    "",
  ].join("\n");
}
