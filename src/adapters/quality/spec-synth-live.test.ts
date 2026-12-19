import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSynthesizedProof } from "../../contexts/quality";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsWorkspaceStore } from "../state/fs-workspace-store";

const HAS_Z3 = Bun.spawnSync(["which", "z3"]).exitCode === 0;

describe("Live Z3 AST Spec Synthesis (sound proofs + real bug counterexamples)", () => {
  test.skipIf(!HAS_Z3)(
    "proves sound TS functions and catches real division-by-zero & @ensures bugs with Z3 witnesses",
    async () => {
      const env = createTestEnv();
      try {
        const soundPath = join(env.root, "sound.ts");
        const buggyPath = join(env.root, "buggy.ts");
        writeFileSync(
          soundPath,
          [
            "export function clampScore(x: number): number { return Math.min(100, Math.max(0, x)); }",
            "export function safeDivide(a: number, b: number): number { if (b === 0) return 0; return a / b; }",
            "/** @ensures result >= 0 */",
            "export function nonNegCost(usd: number): number { return Math.max(0, usd); }",
          ].join("\n"),
        );
        writeFileSync(
          buggyPath,
          [
            "export function unsafeDivide(a: number, b: number): number { return a / b; }",
            "/** @ensures result >= 0 */",
            "export function buggySub(x: number): number { return x - 10; }",
          ].join("\n"),
        );

        const ws = new FsWorkspaceStore(
          new BunProcessRunner(),
          { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir },
          env.root,
        );
        const sound = await runSynthesizedProof(soundPath, ws);
        expect(sound.report?.certificate.verdict).toBe("proved");
        expect(sound.report?.certificate.proved).toBe(3);
        expect(sound.report?.certificate.counterexamples).toBe(0);

        const buggy = await runSynthesizedProof(buggyPath, ws);
        expect(buggy.report?.certificate.verdict).toBe("counterexample");
        expect(buggy.report?.certificate.counterexamples).toBe(2);
        expect(buggy.report?.suggestedGuards.some((g) => g.includes("if (b === 0)"))).toBe(true);
      } finally {
        env.cleanup();
      }
    },
  );
});
