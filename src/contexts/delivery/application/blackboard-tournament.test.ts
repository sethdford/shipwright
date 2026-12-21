import { describe, expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import type { DeliveryPorts } from "../ports";
import { runAttempts } from "./adaptive";
import type { TournamentRequest } from "./attempts";

describe("Cross-Attempt Shared-Blackboard Live Adaptive Tournament", () => {
  test("propagates Attempt 1 failing dead-end and localized files into Attempt 2 builder prompt", async () => {
    const seenPrompts: string[] = [];
    let attemptNum = 0;
    const ports: DeliveryPorts = {
      agent: {
        decide: async () => {
          throw new Error("unused");
        },
        runTask: async (spec) => {
          seenPrompts.push(spec.prompt);
          return ok({
            summary: "built",
            usage: { costUsd: 0.1, inputTokens: 10, outputTokens: 10, durationMs: 5 },
            turns: 1,
            sessionId: `sess-${seenPrompts.length}`,
          });
        },
      },
      workspaces: {
        baseSha: async () => ok("base-sha"),
        create: async (label) => ok({ label, path: `/tmp/ws-${label}` }),
        snapshot: async (ws) =>
          ok({
            sha: `sha-${ws.label}`,
            files: ["src/billing.ts"],
            patch: `diff --git a/src/billing.ts b/src/billing.ts\n--- a/src/billing.ts\n+++ b/src/billing.ts\n@@ -1 +1 @@\n+export const v = "${ws.label}";\n`,
          }),
        overlay: async () => ok(undefined),
        reset: async () => ok(undefined),
        remove: async () => ok(undefined),
        adopt: async () => ok(undefined),
      },
      commands: {
        run: async () => {
          attemptNum += 1;
          return attemptNum === 1
            ? ok({ passed: false, timedOut: false, tail: "FAIL: tax rounding off by 1 cent" })
            : ok({ passed: true, timedOut: false, tail: "all tests passed" });
        },
      },
      verifier: {
        readiness: async () => null,
        score: async () => 0.95,
      },
      random: () => 0.5,
    };

    const req: TournamentRequest = {
      goal: "Fix tax rounding",
      attempts: 2,
      budgetUsd: 2,
      model: "sonnet",
      judgeModel: "sonnet",
      testCommand: "bun test",
      setupCommand: null,
      maxTurns: 5,
      buildTimeoutMs: 10_000,
      testTimeoutMs: 10_000,
      adopt: false,
      adaptive: "enforce",
      stopAt: 0.9,
    };

    const run = await runAttempts(ports, req, "base-sha", 1, {
      requested: "enforce",
      mode: "enforce",
      verifier: ports.verifier ?? null,
      notes: [],
    });

    expect(run.attempts).toHaveLength(2);
    expect(seenPrompts[0]).not.toContain("Cross-Attempt Shared Blackboard");
    expect(seenPrompts[1]).toContain("## Cross-Attempt Shared Blackboard (1 prior attempt(s))");
    expect(seenPrompts[1]).toContain(
      "[dead_end · a1] [src/billing.ts] FAIL: tax rounding off by 1 cent",
    );
  });
});
