import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { BunProcessRunner } from "../adapters/process/bun-process-runner";
import { FsWorkspaceStore } from "../adapters/state/fs-workspace-store";
import { runMoonshotsCommand } from "../contexts/platform";
import { extractFunctionSpecs } from "../contexts/quality";
import { createTestEnv } from "./test-env";

describe("Project Groundtruth Wave 3: Live Repo Verification & Proof Soundness", () => {
  test("shipwright moonshots verify runs on a real workspace file, writes v19-telemetry.json, and fails closed on missing files", async () => {
    const env = createTestEnv();
    try {
      const target = join(env.root, "checkout.ts");
      writeFileSync(
        target,
        `// @slo checkout-latency\nexport function charge(a: number) { return "INSERT INTO payments VALUES (1)"; }\n`,
      );
      const ws = new FsWorkspaceStore(new BunProcessRunner(), { HOME: env.home }, env.root);
      const out: string[] = [];
      const errOut: string[] = [];
      const code = await runMoonshotsCommand(
        ["verify", "--file", target, "--issue-text", "Add idempotent checkout webhook", "--json"],
        ws,
        { out: (l) => out.push(l), err: (l) => errOut.push(l) },
      );
      expect(code).toBe(0);
      expect(errOut).toHaveLength(0);
      const parsed = JSON.parse(out.join("\n")) as {
        sampleDemo: boolean;
        trustFeedVerified: boolean;
        blastRadius: { affectedSlos: string[]; downstreamImpacted: string[] };
        specLock: { specLockDigest: string } | null;
      };
      expect(parsed.sampleDemo).toBe(false);
      expect(parsed.trustFeedVerified).toBe(true);
      expect(parsed.blastRadius.affectedSlos).toContain("slo:checkout-latency");
      expect(parsed.blastRadius.downstreamImpacted).toContain("table:payments");
      expect(parsed.specLock?.specLockDigest).toMatch(/^[0-9a-f]{64}$/);

      const telemetryRaw = await ws.readText(`${env.home}/.shipwright/v19-telemetry.json`);
      expect(telemetryRaw).not.toBeNull();
      const tel = JSON.parse(telemetryRaw ?? "{}") as {
        moonshotsVerified: number;
        blastRadiusChecks: number;
        specLocksVerified: number;
      };
      expect(tel.moonshotsVerified).toBe(1);
      expect(tel.blastRadiusChecks).toBe(1);
      expect(tel.specLocksVerified).toBe(1);

      const missing = await runMoonshotsCommand(
        ["verify", "--file", join(env.root, "missing.ts")],
        ws,
        { out: () => {}, err: (l) => errOut.push(l) },
      );
      expect(missing).toBe(1);
    } finally {
      env.cleanup();
    }
  });

  test("spec-synth-ast rejects post-division zero guard and accepts pre-division zero guard", () => {
    const postGuard = `export function bad(a: number, b: number) {\n  const r = a / b;\n  if (b === 0) return 0;\n  return r;\n}\n`;
    const preGuard = `export function good(a: number, b: number) {\n  if (b === 0) return 0;\n  return a / b;\n}\n`;
    const badSpec = extractFunctionSpecs(postGuard)[0];
    const goodSpec = extractFunctionSpecs(preGuard)[0];
    expect(badSpec?.divisions[0]?.guardedZero).toBe(false);
    expect(goodSpec?.divisions[0]?.guardedZero).toBe(true);
  });
});
