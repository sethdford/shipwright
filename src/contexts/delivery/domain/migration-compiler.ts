/**
 * Moonshot 15 (ADR-0073): Autonomous Large-Scale Migration Compiler.
 *
 * Rejects NaN/negative/oversized LOC, duplicate moduleIds, destructive DDL, breaking
 * symbol removals, and cyclic dependencies while packing modules into bisectable PR waves.
 */
import { sha256Hex } from "../../../shared/kernel/sha256";

export interface MigrationUnit {
  readonly moduleId: string;
  readonly estimatedLoc: number;
  readonly dependsOn: readonly string[];
  readonly exportedSymbolsBefore: readonly string[];
  readonly exportedSymbolsAfter: readonly string[];
  readonly hasDestructiveDdl?: boolean;
}

export interface MigrationPrWave {
  readonly waveIndex: number;
  readonly modules: readonly string[];
  readonly totalLoc: number;
  readonly bisectable: boolean;
}

export interface CompiledMigrationPlan {
  readonly schema: "migration-compiler-plan-v1";
  readonly safe: boolean;
  readonly totalModules: number;
  readonly prWaves: readonly MigrationPrWave[];
  readonly violations: readonly string[];
  readonly planDigest: string;
}

function packIntoSizeBoundedWaves(
  orderedLayers: readonly (readonly MigrationUnit[])[],
  maxLocPerPr: number,
): MigrationPrWave[] {
  const waves: MigrationPrWave[] = [];
  let waveIndex = 1;
  for (const layer of orderedLayers) {
    let bucket: string[] = [];
    let loc = 0;
    for (const u of layer) {
      if (bucket.length > 0 && loc + u.estimatedLoc > maxLocPerPr) {
        waves.push({ waveIndex: waveIndex++, modules: bucket, totalLoc: loc, bisectable: true });
        bucket = [];
        loc = 0;
      }
      bucket.push(u.moduleId);
      loc += u.estimatedLoc;
    }
    if (bucket.length > 0) {
      waves.push({ waveIndex: waveIndex++, modules: bucket, totalLoc: loc, bisectable: true });
    }
  }
  return waves;
}

function validateUnits(
  units: readonly MigrationUnit[],
  maxLocPerPr: number,
  violations: string[],
): Map<string, MigrationUnit> {
  const byId = new Map<string, MigrationUnit>();
  for (const u of units) {
    if (byId.has(u.moduleId)) {
      violations.push(`Duplicate moduleId in migration plan: ${u.moduleId}`);
      continue;
    }
    byId.set(u.moduleId, u);
    if (!Number.isFinite(u.estimatedLoc) || u.estimatedLoc < 0) {
      violations.push(`${u.moduleId}: estimatedLoc must be finite and >= 0`);
    } else if (u.estimatedLoc > maxLocPerPr) {
      violations.push(
        `${u.moduleId}: estimatedLoc (${u.estimatedLoc}) exceeds maxLocPerPr (${maxLocPerPr})`,
      );
    }
    if (u.hasDestructiveDdl) {
      violations.push(`${u.moduleId}: destructive DDL forbidden without expand-contract split`);
    }
    const afterSet = new Set(u.exportedSymbolsAfter);
    for (const sym of u.exportedSymbolsBefore) {
      if (!afterSet.has(sym))
        violations.push(`${u.moduleId}: breaking removal of exported symbol "${sym}"`);
    }
  }
  return byId;
}

function topoSortLayers(byId: ReadonlyMap<string, MigrationUnit>): {
  layers: MigrationUnit[][];
  cyclic: boolean;
} {
  const indeg = new Map<string, number>([...byId.keys()].map((id) => [id, 0]));
  const children = new Map<string, string[]>([...byId.keys()].map((id) => [id, []]));
  for (const u of byId.values()) {
    for (const dep of u.dependsOn) {
      if (!byId.has(dep)) continue;
      indeg.set(u.moduleId, (indeg.get(u.moduleId) ?? 0) + 1);
      children.get(dep)?.push(u.moduleId);
    }
  }
  const layers: MigrationUnit[][] = [];
  let visited = 0;
  let frontier = [...indeg.entries()]
    .filter(([, d]) => d === 0)
    .map(([id]) => id)
    .sort();
  while (frontier.length > 0) {
    layers.push(frontier.map((id) => byId.get(id)).filter((x): x is MigrationUnit => Boolean(x)));
    visited += frontier.length;
    const next: string[] = [];
    for (const id of frontier) {
      for (const ch of children.get(id) ?? []) {
        const d = (indeg.get(ch) ?? 1) - 1;
        indeg.set(ch, d);
        if (d === 0) next.push(ch);
      }
    }
    frontier = next.sort();
  }
  return { layers, cyclic: visited !== byId.size };
}

export function compileMigrationPlan(
  units: readonly MigrationUnit[],
  maxLocPerPr = 400,
): CompiledMigrationPlan {
  const violations: string[] = [];
  if (units.length === 0) violations.push("Migration plan cannot be empty");
  const validCap = Number.isFinite(maxLocPerPr) && maxLocPerPr >= 50;
  if (!validCap)
    violations.push(`Invalid maxLocPerPr: ${String(maxLocPerPr)} (must be finite >= 50)`);
  const effectiveCap = validCap ? maxLocPerPr : 400;
  const byId = validateUnits(units, effectiveCap, violations);
  const { layers, cyclic } = topoSortLayers(byId);
  if (cyclic) violations.push("Cyclic module dependency detected in migration graph");
  const prWaves = packIntoSizeBoundedWaves(layers, effectiveCap);
  const safe = violations.length === 0;
  return {
    schema: "migration-compiler-plan-v1",
    safe,
    totalModules: units.length,
    prWaves,
    violations,
    planDigest: sha256Hex(JSON.stringify([safe, prWaves, violations])),
  };
}
