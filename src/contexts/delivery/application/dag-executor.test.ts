import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import type { StageFailure } from "../domain/stage-usage";
import { type DagTaskNode, scheduleTaskDag } from "../domain/task-dag";
import { buildSubtasks, type SubtaskOutcome, type SubtaskPorts } from "./dag-executor";

const diffFor = (path: string) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,3 @@\n+line\n`;

const task = (id: string, dependsOn: readonly string[] = [], ownedPaths = [`src/${id}.ts`]) =>
  ({ id, role: "builder", title: id, goal: `Build ${id}`, dependsOn, ownedPaths }) as const;

const failure = (message: string): StageFailure => ({ kind: "failed", message });

interface Change {
  readonly diff?: string;
  readonly failure?: StageFailure;
}

/** Runs the subtasks. `made` says what a worker does instead of changing its own file. */
async function run(
  nodes: readonly DagTaskNode[],
  made: Readonly<Record<string, Change>> = {},
  over: Partial<SubtaskPorts> = {},
  maxConcurrency = 4,
) {
  const dag = scheduleTaskDag("77", nodes);
  if (!dag.ok) throw new Error(dag.error);
  const started: string[] = [];
  const upstream = new Map<string, readonly string[]>();
  let [clock, active, peak] = [1000, 0, 0];
  const ports: SubtaskPorts = {
    now: () => clock,
    isFinal: (f) => f.message === "sign-in refused",
    land: async (nodeId, head) => ok(`${head}+${nodeId}`),
    build: async (node, base, landed): Promise<SubtaskOutcome> => {
      started.push(`${node.id} on ${base}`);
      upstream.set(node.id, [...landed.keys()]);
      active += 1;
      peak = Math.max(peak, active);
      await Bun.sleep(2);
      active -= 1;
      clock += 50;
      const mine = { diff: diffFor(`src/${node.id}.ts`), ...made[node.id] };
      return {
        nodeId: node.id,
        summary: `${node.id} done`,
        costUsd: 0.25,
        durationMs: 200,
        ...mine,
      };
    },
    ...over,
  };
  const options = { maxConcurrency, lockedPaths: ["tests/locked.test.ts"] };
  const report = await buildSubtasks(dag.value, "base", ports, options);
  return { report, started, upstream, peak };
}

describe("the subtasks of an issue", () => {
  test("are built side by side, and the next wave starts from what landed", async () => {
    const { report, started, upstream, peak } = await run([
      task("api"),
      task("store"),
      task("page", ["api", "store"]),
    ]);
    expect(started).toEqual(["api on base", "store on base", "page on base+api+store"]);
    expect(upstream.get("page")).toEqual(["api", "store"]);
    expect(peak).toBe(2);
    expect(report).toMatchObject({
      landed: ["api", "store", "page"],
      open: [],
      head: "base+api+store+page",
      totalCostUsd: 0.75,
    });
    expect(report.speedupRatio).toBeGreaterThan(1);
  });

  test("never run more at a time than allowed", async () => {
    const { peak } = await run([task("a"), task("b"), task("c")], {}, {}, 1);
    expect(peak).toBe(1);
  });

  test("stay open when one fails, with those that need it, and the others go on", async () => {
    const { report, started } = await run(
      [task("api"), task("store"), task("page", ["api"]), task("import", ["store"])],
      { api: { failure: failure("the tests fail") } },
    );
    expect(started).toEqual(["api on base", "store on base", "import on base+store"]);
    expect(report.landed).toEqual(["store", "import"]);
    expect(report.open).toEqual([
      { nodeId: "api", reason: "the tests fail" },
      { nodeId: "page", reason: "it needs api, which did not land" },
    ]);
    expect(report.totalCostUsd).toBe(0.75);
    expect(report.refused).toBeUndefined();
  });

  test("stay open when their patch breaks a rule or does not fit", async () => {
    const shared = diffFor("src/shared.ts");
    const { report } = await run([task("a", [], []), task("b", [], []), task("c"), task("d")], {
      a: { diff: shared },
      b: { diff: shared },
      c: { diff: diffFor("tests/locked.test.ts") },
      d: { diff: diffFor("src/other.ts") },
    });
    expect(report.landed).toEqual(["a"]);
    expect(Object.fromEntries(report.open.map((o) => [o.nodeId, o.reason]))).toEqual({
      b: "its patch and the one of a both change the same lines of src/shared.ts",
      c: "its patch changes tests/locked.test.ts (holdout tampered)",
      d: "its patch changes src/other.ts (outside owned paths)",
    });
  });

  test("both land when they change different places of one file", async () => {
    const at = (line: number) =>
      diffFor("src/shared.ts").replace("-1,2 +1,3", `-${line},2 +${line},3`);
    const { report } = await run([task("a", [], []), task("b", [], [])], {
      a: { diff: at(1) },
      b: { diff: at(40) },
    });
    expect(report.landed).toEqual(["a", "b"]);
  });

  test("stay open when the checkout refuses their patch", async () => {
    const land: SubtaskPorts["land"] = async (id, head) =>
      id === "a" ? err(failure("patch refused")) : ok(`${head}+${id}`);
    const { report } = await run([task("a"), task("b")], {}, { land });
    expect(report).toMatchObject({
      landed: ["b"],
      open: [{ nodeId: "a", reason: "patch refused" }],
      head: "base+b",
    });
  });

  test("stop when the account is refused", async () => {
    const refused = failure("sign-in refused");
    const { report, started } = await run([task("a"), task("b", ["a"]), task("c", ["b"])], {
      a: { failure: refused },
    });
    expect(started).toEqual(["a on base"]);
    expect(report.refused).toEqual(refused);
  });
});
