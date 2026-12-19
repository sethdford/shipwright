import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runPatchGuardProof, runSynthesizedProof } from "../../contexts/quality";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { FsWorkspaceStore } from "../state/fs-workspace-store";

const HAS_Z3 = Bun.spawnSync(["which", "z3"]).exitCode === 0;

describe("Live Z3 AST Spec Synthesis, SpecGuard Anti-Vacuity & PatchGuard 10-CVE", () => {
  test.skipIf(!HAS_Z3)(
    "proves sound TS functions, catches real bugs, and blocks vacuous preconditions with live Z3",
    async () => {
      const env = createTestEnv();
      try {
        const soundPath = join(env.root, "sound.ts");
        const buggyPath = join(env.root, "buggy.ts");
        const vacuousPath = join(env.root, "vacuous.ts");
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
        writeFileSync(
          vacuousPath,
          [
            "/** @requires x > 10",
            " * @requires x < 5",
            " * @ensures result >= 999 */",
            "export function vacuousCheat(x: number): number { return x; }",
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

        const buggy = await runSynthesizedProof(buggyPath, ws);
        expect(buggy.report?.certificate.verdict).toBe("counterexample");
        expect(buggy.report?.certificate.counterexamples).toBe(2);
        expect(buggy.report?.suggestedGuards.some((g) => g.includes("if (b === 0)"))).toBe(true);

        const vacuous = await runSynthesizedProof(vacuousPath, ws);
        expect(vacuous.report?.certificate.verdict).toBe("counterexample");
        expect(vacuous.report?.certificate.obligations[0]?.counterexample?.vacuity).toBe(
          "unsatisfiable_preconditions",
        );
      } finally {
        env.cleanup();
      }
    },
  );

  test.skipIf(!HAS_Z3)(
    "PatchGuard live Z3 catches CVE exploits + shallow bypasses and proves root-cause patches unsat",
    async () => {
      const env = createTestEnv();
      try {
        const ws = new FsWorkspaceStore(
          new BunProcessRunner(),
          { HOME: env.home, SHIPWRIGHT_STATE_DIR: env.stateDir },
          env.root,
        );
        const shallowPath = join(env.root, "shallow-cve.ts");
        const safePath = join(env.root, "safe-cve.ts");
        writeFileSync(
          shallowPath,
          [
            "export function insideSandbox(p: string, root: string) { return p.startsWith(root); }",
            "export function allowAlloc(w: number, h: number, bpp: number) { return w <= 10000 && h <= 10000; }",
          ].join("\n"),
        );
        writeFileSync(
          safePath,
          [
            'export function insideSandbox(p: string, root: string) { return p.startsWith(root + "/"); }',
            "export function allowAlloc(w: number, h: number, bpp: number) { return w > 0 && h > 0 && bpp > 0 && w * h * bpp <= 100000000; }",
          ].join("\n"),
        );

        const shallowRes = await runPatchGuardProof(shallowPath, ws);
        expect(shallowRes.report?.passed).toBe(false);
        expect(shallowRes.report?.shallowBypassesFound).toBe(2);

        const safeRes = await runPatchGuardProof(safePath, ws);
        expect(safeRes.report?.passed).toBe(true);
        expect(safeRes.report?.provedSafe).toBe(2);
      } finally {
        env.cleanup();
      }
    },
  );
});
