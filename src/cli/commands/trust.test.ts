import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CryptoTrustPort } from "../../adapters/delivery/crypto-trust-port";
import { SqliteDurability } from "../../adapters/durability/sqlite";
import { BunProcessRunner } from "../../adapters/process/bun-process-runner";
import { captureIO, commandContext } from "../../testing/cli-harness";
import { createTestEnv } from "../../testing/test-env";
import { trustCommand } from "./trust";

describe("shipwright trust CLI E2E", () => {
  test("signs a ProofReceipt with Ed25519, verifies it, and rejects tampered envelopes", async () => {
    const env = await createTestEnv();
    try {
      const durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
      const port = new CryptoTrustPort(
        new BunProcessRunner(),
        durability,
        { HOME: env.home },
        () => env.root,
      );
      const receiptPath = join(env.root, "receipt.json");
      const attPath = join(env.root, "attestation.json");
      writeFileSync(
        receiptPath,
        JSON.stringify({
          schema: 1,
          runId: "run-99",
          issueNumber: "99",
          branch: "feat/demo",
          baseBranch: "main",
          commitSha: "deadbeef12345678",
          generatedAt: "2026-12-18T12:00:00Z",
          sizing: { tier: "S", topology: "solo", roles: ["builder"], attempts: 1 },
          verification: {
            testCommand: "bun test",
            testsPassed: true,
            diffAuditPassed: true,
            diffBlocking: [],
            reviewApproved: true,
            appProofStatus: "pass",
          },
          mutation: { scorePct: 90, killed: 9, survived: 1, total: 10, verdict: "pass" },
        }),
      );

      const signIo = captureIO();
      const signCode = await trustCommand.run(
        ["sign", receiptPath, "--out", attPath],
        commandContext(signIo, undefined, { HOME: env.home }, undefined, { trust: port }),
      );
      expect(signCode).toBe(0);
      expect(signIo.outLines.join("\n")).toContain("alg=ed25519");

      const verifyIo = captureIO();
      const verifyCode = await trustCommand.run(
        ["verify", attPath, "--json"],
        commandContext(verifyIo, undefined, { HOME: env.home }, undefined, { trust: port }),
      );
      expect(verifyCode).toBe(0);
      const parsed = JSON.parse(verifyIo.outLines.join("\n")) as {
        valid: boolean;
        sigValid: boolean;
      };
      expect(parsed.valid).toBe(true);
      expect(parsed.sigValid).toBe(true);

      // Tamper with payload and verify rejection
      const tampered = JSON.parse(readFileSync(attPath, "utf8")) as { payload: string };
      tampered.payload = `${tampered.payload.slice(0, -4)}AAAA`;
      writeFileSync(attPath, JSON.stringify(tampered));

      const badIo = captureIO();
      const badCode = await trustCommand.run(
        ["verify", attPath, "--json"],
        commandContext(badIo, undefined, { HOME: env.home }, undefined, { trust: port }),
      );
      expect(badCode).toBe(1);
      durability.close();
    } finally {
      await env.cleanup();
    }
  });
});
