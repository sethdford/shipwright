import { describe, expect, test } from "bun:test";
import { addBuild, buildsOf, evidenceMap, readBuildHistory } from "./review-evidence";

const LOG = `▸ Iteration 1/20
  Agent: ok — I added it.   ✓ Probe critic approved (round 9/9)
  ✗ Tests failed:
    (fail) a reaches b
    expected 1
  Git: +3 insertions (progress: yes)
    not about the change
  ⚠ Probe critic rejected (1/2) — resuming: negative input
    blocker: src/a.ts:3: f(-1) is 0
▸ Iteration 2/20
  Agent: ok — Fixed, and all tests pass.
  ✓ Probe critic approved (round 2/2)
    checked: bun test a.test.ts
✓ LOOP_COMPLETE accepted on iteration 2/20`;

describe("what a build loop printed, as evidence", () => {
  test("keeps failures and critic checks with their details, and the last claim apart", () => {
    const h = readBuildHistory(LOG);
    expect(h.happened).toEqual([
      "✗ Tests failed:",
      "  (fail) a reaches b",
      "  expected 1",
      "⚠ Probe critic rejected (1/2) — resuming: negative input",
      "  blocker: src/a.ts:3: f(-1) is 0",
      "✓ Probe critic approved (round 2/2)",
      "  checked: bun test a.test.ts",
    ]);
    expect(h.claim).toBe("Fixed, and all tests pass.");
  });

  test("stays small whatever a build printed", () => {
    const h = readBuildHistory(`  Agent: ok — ${"x".repeat(9_000)}\n${"  ✗ no\n".repeat(500)}`);
    expect([h.happened.length, h.claim.length]).toEqual([40, 1_500]);
  });

  test("keeps the last three builds of one run, and nothing of another run or a broken file", () => {
    const build = (claim: string) => ({ happened: [], claim });
    let kept: unknown;
    for (const c of ["1", "2", "3", "4"]) kept = addBuild(kept, "run", build(c));
    expect(buildsOf(kept, "run").map((b) => b.claim)).toEqual(["2", "3", "4"]);
    expect(addBuild(kept, "next", build("n")).builds).toEqual([build("n")]);
    for (const bad of [null, "x", { runId: "run", builds: [1, null, { claim: 2 }] }]) {
      expect(buildsOf(bad, "run")).toEqual([]);
    }
  });
});

describe("the evidence map", () => {
  const lock = {
    criteria: [
      { id: "c1", text: "adds two numbers" },
      { id: "c2", text: "refuses text" },
    ],
    tests: [{ path: "a.test.ts", criteria: ["c1"] }],
  };
  const run = { lock, testCommand: "bun test", oldFailures: [], builds: [readBuildHistory(LOG)] };

  test("names each requirement with its test, and shouts when it has none", () => {
    const map = evidenceMap(run);
    expect(map).toContain("- adds two numbers -> locked test a.test.ts");
    expect(map).toContain("- refuses text -> NO locked test");
    expect(map).toContain("`bun test` passed.");
    expect(map).toContain('the builder CLAIMS, unchecked: "Fixed, and all tests pass."');
  });

  test("does not call a run green when old tests fail in it", () => {
    const map = evidenceMap({ ...run, oldFailures: ["legacy"], coverage: "71%", testCounts: {} });
    expect(map).toContain("failed only where the base fails too");
    expect(map).toContain("- legacy");
    expect(map).toContain("Coverage: 71%");
  });

  test("is empty when the run recorded nothing, and survives a lock it cannot read", () => {
    expect(evidenceMap({ oldFailures: [], builds: [] })).toBe("");
    const odd = { criteria: [{ id: 1, text: 2 }], tests: "x" } as never;
    expect(evidenceMap({ lock: odd, oldFailures: [], builds: [] })).toContain("- 2 -> NO locked");
  });
});
