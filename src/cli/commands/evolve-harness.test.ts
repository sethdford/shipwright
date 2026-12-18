import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { NodeFileReader } from "../../adapters/state/node-file-reader";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { evolveHarnessCommand } from "./evolve-harness";

describe("shipwright evolve-harness CLI E2E", () => {
  test("promotes a Pareto-dominant candidate via paired sign-test and surfaces skill compilation", async () => {
    const env = await createTestEnv();
    try {
      const eventsPath = join(env.home, "runs.json");
      const samples = Array.from({ length: 6 }, (_, i) => [
        {
          runId: `issue-${i}`,
          variant: "v1",
          passed: i < 2,
          mutationKillPct: 70,
          costUsd: 3.1,
          failureClass: i >= 2 ? "type_error" : undefined,
          file: "src/core/parser.ts",
          reworkCycles: 2,
        },
        {
          runId: `issue-${i}`,
          variant: "v2",
          passed: true,
          mutationKillPct: 92,
          costUsd: 1.1,
        },
      ]).flat();
      writeFileSync(eventsPath, JSON.stringify(samples), "utf8");

      const io = captureIO();
      const code = await evolveHarnessCommand.run(
        [
          "--events",
          eventsPath,
          "--baseline",
          "v1",
          "--candidate",
          "v2",
          "--require-promotion",
          "--json",
        ],
        commandContext(io, undefined, { HOME: env.home }, new NodeFileReader()),
      );
      expect(code).toBe(0);
      const parsed = JSON.parse(io.outLines.join("")) as {
        paretoFrontier: string[];
        promotion: { promoted: boolean };
        failureGraph: { skillCandidates: unknown[] };
      };
      expect(parsed.paretoFrontier).toEqual(["v2"]);
      expect(parsed.promotion.promoted).toBe(true);
      expect(parsed.failureGraph.skillCandidates.length).toBeGreaterThan(0);
    } finally {
      env.cleanup();
    }
  });
});
