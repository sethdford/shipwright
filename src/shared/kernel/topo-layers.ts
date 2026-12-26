import { byCodeUnit } from "./order";

export interface TopoItem {
  readonly id: string;
  readonly dependsOn: readonly string[];
}

/**
 * Layers of a dependency graph, dependencies first: an item comes after everything it depends on,
 * and ids within a layer are sorted. Dependencies on unknown ids are ignored. `cyclic` means that
 * a cycle kept some items out of every layer.
 */
export function topoLayers(items: readonly TopoItem[]): { layers: string[][]; cyclic: boolean } {
  const waitingFor = new Map<string, number>(items.map((i) => [i.id, 0]));
  const dependents = new Map<string, string[]>(items.map((i) => [i.id, []]));
  for (const { id, dependsOn } of items) {
    for (const dep of dependsOn.filter((d) => waitingFor.has(d))) {
      waitingFor.set(id, (waitingFor.get(id) ?? 0) + 1);
      dependents.get(dep)?.push(id);
    }
  }
  const layers: string[][] = [];
  let placed = 0;
  let ready = [...waitingFor].filter(([, n]) => n === 0).map(([id]) => id);
  while (ready.length > 0) {
    const layer = ready.toSorted(byCodeUnit);
    layers.push(layer);
    placed += layer.length;
    ready = [];
    for (const id of layer.flatMap((done) => dependents.get(done) ?? [])) {
      const left = (waitingFor.get(id) ?? 1) - 1;
      waitingFor.set(id, left);
      if (left === 0) ready.push(id);
    }
  }
  return { layers, cyclic: placed !== waitingFor.size };
}
