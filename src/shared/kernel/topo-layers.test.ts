import { describe, expect, test } from "bun:test";
import { topoLayers } from "./topo-layers";

const item = (id: string, ...dependsOn: string[]) => ({ id, dependsOn });

describe("topoLayers", () => {
  test("puts dependencies first and sorts each layer by code unit", () => {
    const items = [item("app", "lib", "Api"), item("lib", "core"), item("Api"), item("core")];
    expect(topoLayers(items)).toEqual({
      layers: [["Api", "core"], ["lib"], ["app"]],
      cyclic: false,
    });
  });

  test("reports a cycle and still places what does not depend on it", () => {
    const items = [item("a", "b"), item("b", "a"), item("free")];
    expect(topoLayers(items)).toEqual({ layers: [["free"]], cyclic: true });
    expect(topoLayers([item("self", "self")]).cyclic).toBe(true);
  });

  test("ignores dependencies on unknown ids", () => {
    expect(topoLayers([item("a", "elsewhere")])).toEqual({ layers: [["a"]], cyclic: false });
    expect(topoLayers([])).toEqual({ layers: [], cyclic: false });
  });
});
