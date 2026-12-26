/**
 * Moonshot 6 (ADR-0073): Cross-Repo Atomic Release Trains & Wire-Contract Prover.
 *
 * Validates acyclic dependency DAG, rejects duplicate repos & NaN/negative versions,
 * detects optional->required wire breaks, uses collision-free index-based SMT symbols,
 * and synthesizes a reverse-order atomic rollback plan.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";
import { topoLayers } from "../../../shared/kernel/topo-layers";

export interface WireField {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}

export interface RepoReleaseSpec {
  readonly repo: string;
  readonly prNumber: number;
  readonly dependsOn: readonly string[];
  readonly publishedMajor: number;
  readonly publishedMinor: number;
  readonly minDepMajor: Readonly<Record<string, number>>;
  readonly maxDepMajor: Readonly<Record<string, number>>;
  readonly beforeSchema: readonly WireField[];
  readonly afterSchema: readonly WireField[];
}

export interface ReleaseTrainPlan {
  readonly schema: "release-train-plan-v1";
  readonly safe: boolean;
  readonly mergeWaves: readonly (readonly string[])[];
  readonly rollbackOrder: readonly string[];
  readonly wireViolations: readonly string[];
  readonly cycleDetected: boolean;
  readonly compatibilitySmt2: string;
  readonly planDigest: string;
}

const isNonNegInt = (n: number): boolean => Number.isInteger(n) && n >= 0;

function checkWireCompatibility(repo: RepoReleaseSpec): string[] {
  const afterByName = new Map(repo.afterSchema.map((f) => [f.name, f]));
  const violations: string[] = [];
  if (!isNonNegInt(repo.publishedMajor) || !isNonNegInt(repo.publishedMinor)) {
    violations.push(`${repo.repo}: publishedMajor/Minor must be non-negative integers`);
  }
  for (const prev of repo.beforeSchema) {
    const next = afterByName.get(prev.name);
    if (!next) {
      violations.push(`${repo.repo}: breaking removal of wire field "${prev.name}"`);
      continue;
    }
    if (next.type !== prev.type) {
      violations.push(
        `${repo.repo}: breaking type change on "${prev.name}" (${prev.type} -> ${next.type})`,
      );
    }
    if (!prev.required && next.required) {
      violations.push(`${repo.repo}: breaking change optional -> required on "${prev.name}"`);
    }
  }
  const beforeNames = new Set(repo.beforeSchema.map((f) => f.name));
  for (const next of repo.afterSchema) {
    if (!beforeNames.has(next.name) && next.required) {
      violations.push(`${repo.repo}: breaking addition of required field "${next.name}"`);
    }
  }
  return violations;
}

/** SMT clause that holds when the published major of `dep` is outside the range that `s` accepts. */
function incompatibleClause(
  s: RepoReleaseSpec,
  dep: string,
  idxByRepo: ReadonlyMap<string, number>,
): string {
  const depIdx = idxByRepo.get(dep);
  if (depIdx === undefined) return "true";
  const minM = s.minDepMajor[dep] ?? 0;
  const maxM = s.maxDepMajor[dep] ?? 9999;
  if (!isNonNegInt(minM) || !isNonNegInt(maxM) || minM > maxM) return "true";
  return `(or (< pub_repo_${depIdx} ${minM}) (> pub_repo_${depIdx} ${maxM}))`;
}

function buildCompatibilitySmt2(specs: readonly RepoReleaseSpec[]): string {
  const lines = [
    "; Moonshot 6: Cross-Repo Release Train Version Compatibility (UNSAT => all consumers compatible)",
    "(set-logic QF_LIA)",
  ];
  const idxByRepo = new Map<string, number>();
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    if (!s || idxByRepo.has(s.repo)) continue;
    idxByRepo.set(s.repo, i);
    const maj = isNonNegInt(s.publishedMajor) ? s.publishedMajor : -1;
    lines.push(`(define-fun pub_repo_${i} () Int ${maj < 0 ? "(- 1)" : String(maj)})`);
  }
  const badClauses = specs.flatMap((s) =>
    s.dependsOn.map((dep) => incompatibleClause(s, dep, idxByRepo)),
  );
  lines.push(badClauses.length > 0 ? `(assert (or ${badClauses.join(" ")}))` : "(assert false)");
  lines.push("(check-sat)");
  return lines.join("\n");
}

function checkDepRanges(specs: readonly RepoReleaseSpec[], violations: string[]): void {
  const byRepo = new Map<string, RepoReleaseSpec>();
  for (const s of specs) {
    if (byRepo.has(s.repo)) violations.push(`Duplicate repo in release train: ${s.repo}`);
    else byRepo.set(s.repo, s);
  }
  for (const s of specs) {
    for (const dep of s.dependsOn) {
      const target = byRepo.get(dep);
      if (!target) {
        violations.push(`${s.repo}: missing dependency "${dep}" in train`);
        continue;
      }
      const minM = s.minDepMajor[dep] ?? 0;
      const maxM = s.maxDepMajor[dep] ?? 9999;
      if (!isNonNegInt(minM) || !isNonNegInt(maxM) || minM > maxM) {
        violations.push(`${s.repo}: invalid major range for ${dep}`);
      } else if (target.publishedMajor < minM || target.publishedMajor > maxM) {
        violations.push(
          `${s.repo}: requires ${dep} major in [${minM}, ${maxM}], got ${target.publishedMajor}`,
        );
      }
    }
  }
}

export function planCrossRepoReleaseTrain(specs: readonly RepoReleaseSpec[]): ReleaseTrainPlan {
  const { layers: waves, cyclic: cycle } = topoLayers(
    specs.map((s) => ({ id: s.repo, dependsOn: s.dependsOn })),
  );
  const wireViolations = specs.flatMap(checkWireCompatibility);
  checkDepRanges(specs, wireViolations);
  const rollbackOrder = [...waves].reverse().flat();
  const compatibilitySmt2 = buildCompatibilitySmt2(specs);
  const safe = !cycle && wireViolations.length === 0 && specs.length > 0;
  return {
    schema: "release-train-plan-v1",
    safe,
    mergeWaves: waves,
    rollbackOrder,
    wireViolations,
    cycleDetected: cycle,
    compatibilitySmt2,
    planDigest: sha256Hex(JSON.stringify([waves, wireViolations, compatibilitySmt2])),
  };
}
