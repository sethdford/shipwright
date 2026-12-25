import { describe, expect, test } from "bun:test";
import { runRulesCommand } from "../../contexts/learning";
import { createTestEnv } from "../../testing/test-env";

describe("shipwright rules CLI (RuleEvolve v10.0)", () => {
  test("fails closed without --ratchet-accept and promotes when ratchet accepts under budget", async () => {
    const env = createTestEnv();
    try {
      const ws = {
        home: env.home,
        cwd: env.home,
        env: {},
        runEvents: async () => [],
        appendText: async () => {},
        readText: async () => null,
        writeText: async () => {},
        exists: async () => false,
        listDir: async () => [],
        remove: async () => {},
        run: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
      };
      const out1: string[] = [];
      const code1 = await runRulesCommand(["evolve", "--demo", "--json"], ws, {
        out: (t) => out1.push(t),
        err: () => {},
      });
      expect(code1).toBe(0);
      const parsed1 = JSON.parse(out1.join(""));
      expect(parsed1.decision.promoted).toBe(false);
      expect(parsed1.proposal.mutations.length).toBeGreaterThanOrEqual(2);

      const out2: string[] = [];
      const code2 = await runRulesCommand(["evolve", "--demo", "--ratchet-accept", "--json"], ws, {
        out: (t) => out2.push(t),
        err: () => {},
      });
      expect(code2).toBe(0);
      const parsed2 = JSON.parse(out2.join(""));
      expect(parsed2.decision.promoted).toBe(true);
    } finally {
      env.cleanup();
    }
  });
});
