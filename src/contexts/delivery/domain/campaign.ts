import { trimEndChars } from "../../../shared/kernel/text";

/**
 * Shipwright v8.0 Pillar 5 (`SWE-EVO`, arXiv:2512.18470 / `SWE Refactor Bench`, arXiv:2608.23564):
 * Third-Generation Multi-PR Release Evolution Campaign Engine (F1 pure domain).
 *
 * Orchestrates interdependent multi-PR release campaigns:
 *   - Topological wave planner with cycle detection and disjoint owned-path isolation
 *   - Inter-PR ABI / contract dependency verifier (fails closed on broken upstream exports)
 *   - Stacked rollback & rebase planner keeping `main` green at every merge
 */

export interface CampaignPrNode {
  readonly id: string;
  readonly title: string;
  readonly dependsOn: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly exportedContracts: readonly string[];
  readonly consumedContracts: readonly string[];
}

export interface CampaignManifest {
  readonly id: string;
  readonly title: string;
  readonly prs: readonly CampaignPrNode[];
}

export interface CampaignWave {
  readonly wave: number;
  readonly prIds: readonly string[];
  readonly ownedPaths: readonly string[];
}

export interface ContractEdge {
  readonly contract: string;
  readonly providerPrId: string;
  readonly consumerPrId: string;
}

export interface CampaignPlan {
  readonly schema: 1;
  readonly campaignId: string;
  readonly valid: boolean;
  readonly waves: readonly CampaignWave[];
  readonly contractEdges: readonly ContractEdge[];
  readonly errors: readonly string[];
}

export interface ContractViolation {
  readonly contract: string;
  readonly providerPrId: string;
  readonly consumerPrId: string;
  readonly reason: string;
}

export interface ContractVerificationReport {
  readonly schema: 1;
  readonly campaignId: string;
  readonly verdict: "PASS" | "BROKEN_CONTRACT";
  readonly violations: readonly ContractViolation[];
  readonly impactedPrIds: readonly string[];
}

export interface RollbackRebasePlan {
  readonly schema: 1;
  readonly campaignId: string;
  readonly failedPrId: string;
  readonly revertPrIds: readonly string[];
  readonly rebasePrIds: readonly string[];
  readonly safeKeepPrIds: readonly string[];
  readonly steps: readonly string[];
}

function pathsOverlap(a: string, b: string): boolean {
  const na = trimEndChars(a, "/");
  const nb = trimEndChars(b, "/");
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

function hasPathCollision(pathsA: readonly string[], pathsB: readonly string[]): boolean {
  return pathsA.some((a) => pathsB.some((b) => pathsOverlap(a, b)));
}

function buildContractEdges(prs: readonly CampaignPrNode[]): {
  readonly edges: ContractEdge[];
  readonly errors: string[];
} {
  const providers = new Map<string, string>();
  const edges: ContractEdge[] = [];
  const errors: string[] = [];
  for (const pr of prs) {
    for (const c of pr.exportedContracts) providers.set(c, pr.id);
  }
  for (const pr of prs) {
    for (const c of pr.consumedContracts) {
      const provider = providers.get(c);
      if (!provider) {
        errors.push(`PR '${pr.id}' consumes undeclared contract '${c}'`);
      } else if (provider !== pr.id) {
        edges.push({ contract: c, providerPrId: provider, consumerPrId: pr.id });
      }
    }
  }
  return { edges, errors };
}

function packDisjointWave(ready: readonly CampaignPrNode[]): readonly CampaignPrNode[] {
  const chosen: CampaignPrNode[] = [];
  const wavePaths: string[] = [];
  for (const node of ready) {
    if (hasPathCollision(wavePaths, node.ownedPaths)) continue;
    chosen.push(node);
    wavePaths.push(...node.ownedPaths);
  }
  return chosen;
}

/** Plans conflict-free topological waves with cycle detection and disjoint owned-path packing. */
export function planReleaseCampaign(manifest: CampaignManifest): CampaignPlan {
  const byId = new Map(manifest.prs.map((p) => [p.id, p]));
  const errors: string[] = [];
  for (const pr of manifest.prs) {
    for (const dep of pr.dependsOn) {
      if (!byId.has(dep)) errors.push(`PR '${pr.id}' depends on unknown PR '${dep}'`);
    }
  }
  const { edges, errors: edgeErrors } = buildContractEdges(manifest.prs);
  errors.push(...edgeErrors);
  const done = new Set<string>();
  const waves: CampaignWave[] = [];
  while (done.size < manifest.prs.length) {
    const ready = manifest.prs.filter(
      (p) => !done.has(p.id) && p.dependsOn.every((d) => done.has(d) || !byId.has(d)),
    );
    if (ready.length === 0) {
      const stuck = manifest.prs.filter((p) => !done.has(p.id)).map((p) => p.id);
      errors.push(`Dependency cycle detected involving PRs: ${stuck.join(", ")}`);
      break;
    }
    const packed = packDisjointWave(ready);
    for (const p of packed) done.add(p.id);
    waves.push({
      wave: waves.length + 1,
      prIds: packed.map((p) => p.id),
      ownedPaths: packed.flatMap((p) => p.ownedPaths),
    });
  }
  return {
    schema: 1,
    campaignId: manifest.id,
    valid: errors.length === 0,
    waves,
    contractEdges: edges,
    errors,
  };
}

/** Fails closed if any upstream PR drops or omits a contract consumed by a downstream PR. */
export function verifyCampaignContracts(
  manifest: CampaignManifest,
  actualExportsByPr: Readonly<Record<string, readonly string[]>>,
): ContractVerificationReport {
  const { edges } = buildContractEdges(manifest.prs);
  const violations: ContractViolation[] = [];
  const impacted = new Set<string>();
  for (const edge of edges) {
    const actual = actualExportsByPr[edge.providerPrId];
    if (!actual?.includes(edge.contract)) {
      violations.push({
        contract: edge.contract,
        providerPrId: edge.providerPrId,
        consumerPrId: edge.consumerPrId,
        reason: `Upstream PR '${edge.providerPrId}' omitted contract '${edge.contract}' required by '${edge.consumerPrId}'`,
      });
      impacted.add(edge.consumerPrId);
    }
  }
  return {
    schema: 1,
    campaignId: manifest.id,
    verdict: violations.length === 0 ? "PASS" : "BROKEN_CONTRACT",
    violations,
    impactedPrIds: [...impacted],
  };
}

/** Computes a minimal safe stacked rollback and rebase plan when a campaign PR regresses. */
export function planStackedRollbackAndRebase(
  manifest: CampaignManifest,
  failedPrId: string,
): RollbackRebasePlan {
  const dependents = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const pr of manifest.prs) {
      if (dependents.has(pr.id) || pr.id === failedPrId) continue;
      if (pr.dependsOn.includes(failedPrId) || pr.dependsOn.some((d) => dependents.has(d))) {
        dependents.add(pr.id);
        changed = true;
      }
    }
  }
  const plan = planReleaseCampaign(manifest);
  const ordered = plan.waves.flatMap((w) => w.prIds);
  const rebasePrIds = ordered.filter((id) => dependents.has(id));
  const revertPrIds = [...rebasePrIds].reverse().concat([failedPrId]);
  const safeKeepPrIds = ordered.filter((id) => id !== failedPrId && !dependents.has(id));
  const steps = [
    ...revertPrIds.map((id) => `Revert or quarantine ${id} to keep main green`),
    `Repair and re-verify ${failedPrId} with PCC proof gates`,
    ...rebasePrIds.map((id) => `Rebase ${id} onto repaired ${failedPrId} and re-verify contracts`),
  ];
  return {
    schema: 1,
    campaignId: manifest.id,
    failedPrId,
    revertPrIds,
    rebasePrIds,
    safeKeepPrIds,
    steps,
  };
}
