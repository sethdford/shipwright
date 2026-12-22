/**
 * Shipwright v18.0 (ADR-0043): Live, non-mocked End-to-End Proofs across ALL 6 Deep-Frontier Pillars:
 *   1. Unbounded k-Induction (Z3 QF_LIA) + real Lean 4 `unbounded_no_split_brain` (`protocol --inductive`)
 *   2. True Arithmetic ZK Proofs in zero-crate Rust `zk-prover-rs` (`zk --circuit`, `--debits`/`--credits`, `--verify-circuit`)
 *   3. RFC 6962 Transparency Log + Hardware Enclave Quote Verifier (`enclave demo`, `verify-quote`)
 *   4. Assume-Guarantee Compositional Multi-Service Verifier (`compose demo`)
 *   5. Adversarial Chaos-to-Invariant Synthesizer (`chaos demo`, ddmin + Z3 `sat->unsat`)
 *   6. Live Closed-Loop Proof-Carrying Autopilot (`autopilot demo` + offline PQ receipt verification)
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { rustupEnv } from "../../testing/rustup-env";
import { createTestEnv } from "../../testing/test-env";
import { BunProcessRunner } from "../process/bun-process-runner";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const CLI_PATH = join(REPO_ROOT, "src/cli.ts");

async function runCliJson(
  runner: BunProcessRunner,
  home: string,
  stateDir: string,
  args: readonly string[],
): Promise<{ readonly exitCode: number; readonly data: Record<string, unknown> }> {
  const res = await runner.run({
    argv: [
      "env",
      `HOME=${home}`,
      ...(await rustupEnv(runner)),
      `SHIPWRIGHT_STATE_DIR=${stateDir}`,
      "bun",
      CLI_PATH,
      ...args,
    ],
    cwd: REPO_ROOT,
    timeoutMs: 45_000,
  });
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(res.stdout.trim()) as Record<string, unknown>;
  } catch {
    data = { raw: res.stdout };
  }
  return { exitCode: res.exitCode, data };
}

describe("Shipwright v18.0 Deep-Frontier Live E2E Proofs (Zero Mocks)", () => {
  test("executes all 6 v18 pillars live, verifies tamper rejection, and writes v18-telemetry.json", async () => {
    const testEnv = createTestEnv();
    const runner = new BunProcessRunner();
    const run = (args: readonly string[]) =>
      runCliJson(runner, testEnv.home, testEnv.stateDir, args);

    try {
      // Pillar 1: Unbounded k-Induction + Lean 4
      const ind = await run(["protocol", "--inductive", "--json"]);
      expect(ind.exitCode).toBe(0);
      expect(ind.data.passed).toBe(true);
      expect(ind.data.leaseUnboundedProved).toBe(true);
      expect(ind.data.sagaUnboundedProved).toBe(true);
      expect(ind.data.unfencedRejectedInductively).toBe(true);

      // Pillar 2: Zero-crate Rust secp256k1 Pedersen + 24-bit CDS ZK Circuit + offline tamper rejection
      const zkSelf = await run(["zk", "--circuit", "--json"]);
      expect(zkSelf.exitCode).toBe(0);
      expect(zkSelf.data.passed).toBe(true);
      expect(zkSelf.data.curve).toBe("secp256k1");

      const balPath = join(testEnv.home, "bal-proof.json");
      const bal = await run([
        "zk",
        "--circuit",
        "--debits",
        "400,600",
        "--credits",
        "750,250",
        "--out",
        balPath,
        "--json",
      ]);
      expect(bal.exitCode).toBe(0);
      expect(existsSync(balPath)).toBe(true);
      expect((await run(["zk", "--verify-circuit", balPath, "--json"])).exitCode).toBe(0);

      // Tamper the Pedersen proof and confirm fail-closed exit 2
      const tamperedBalPath = join(testEnv.home, "bal-tampered.json");
      const proofObj = JSON.parse(readFileSync(balPath, "utf8")) as Record<string, unknown>;
      proofObj.zResp = "0".repeat(64);
      writeFileSync(tamperedBalPath, JSON.stringify(proofObj));
      expect((await run(["zk", "--verify-circuit", tamperedBalPath, "--json"])).exitCode).toBe(2);

      // Unpaired --debits without --credits must fail closed
      expect((await run(["zk", "--circuit", "--debits", "100", "--json"])).exitCode).toBe(2);

      // Standalone 24-bit CDS SLO proof roundtrip
      const sloPath = join(testEnv.home, "slo-proof.json");
      expect(
        (
          await run([
            "zk",
            "--prove-slo",
            "--observed",
            "120",
            "--limit",
            "250",
            "--out",
            sloPath,
            "--json",
          ])
        ).exitCode,
      ).toBe(0);
      expect((await run(["zk", "--verify-slo", sloPath, "--json"])).exitCode).toBe(0);

      // Pillar 3: RFC 6962 Transparency Log + Hardware Enclave Quote
      const quotePath = join(testEnv.home, "enclave-quote.json");
      const enc = await run(["enclave", "demo", "--out", quotePath, "--json"]);
      expect(enc.exitCode).toBe(0);
      expect(enc.data.rfc6962InclusionProved).toBe(true);
      expect(enc.data.rfc6962ConsistencyProved).toBe(true);
      expect(enc.data.splitViewHistoryRewriteRejected).toBe(true);
      expect(enc.data.debugEnclaveRejected).toBe(true);
      const quote = JSON.parse(readFileSync(quotePath, "utf8")) as { measurementSha256: string };
      const verifyQuote = ["enclave", "verify-quote", "--file", quotePath, "--json"];
      expect((await run(verifyQuote)).exitCode).toBe(2);
      verifyQuote.push("--expected-measurement", quote.measurementSha256);
      // Even with the right measurement, an unsealed quote is intact but not trusted.
      const quoteCheck = await run(verifyQuote);
      expect(quoteCheck.exitCode).toBe(2);
      expect(quoteCheck.data).toMatchObject({ intact: true, sealedByTrustedKey: false });

      // Pillar 4: Assume-Guarantee Compositional Multi-Service Verifier
      const comp = await run(["compose", "demo", "--json"]);
      expect(comp.exitCode).toBe(0);
      expect(comp.data.safeMeshProved).toBe(true);
      expect(comp.data.retryStormRejected).toBe(true);
      expect(comp.data.authDowngradeRejected).toBe(true);

      // Pillar 5: Adversarial Chaos-to-Invariant Synthesizer
      const ch = await run(["chaos", "demo", "--json"]);
      expect(ch.exitCode).toBe(0);
      expect(ch.data.invariantsSynthesized).toBe(4);

      // Pillar 6: Closed-Loop Proof-Carrying Autopilot
      const autoPath = join(testEnv.home, "autopilot-receipt.json");
      const auto = await run(["autopilot", "demo", "--out", autoPath, "--json"]);
      expect(auto.exitCode).toBe(0);
      // The demo runs on sample data, so its receipt is intact but not sealed.
      const autoVerify = await run(["autopilot", "verify", "--file", autoPath, "--json"]);
      expect(autoVerify.exitCode).toBe(2);
      expect(autoVerify.data).toMatchObject({ intact: true, sealedByTrustedKey: false });

      // Telemetry persisted cleanly across all 6 counters
      const tel = JSON.parse(
        readFileSync(join(testEnv.home, ".shipwright/v18-telemetry.json"), "utf8"),
      ) as Record<string, number>;
      expect(tel.inductiveProofsPassed).toBeGreaterThanOrEqual(1);
      expect(tel.zkCircuitsProved).toBeGreaterThanOrEqual(3);
      expect(tel.enclaveLogsVerified).toBeGreaterThanOrEqual(1);
      expect(tel.compositionsProved).toBeGreaterThanOrEqual(1);
      expect(tel.chaosInvariantsSynthesized).toBeGreaterThanOrEqual(4);
      expect(tel.autopilotLoopsProved).toBeGreaterThanOrEqual(1);
    } finally {
      testEnv.cleanup();
    }
  }, 60_000);
});
