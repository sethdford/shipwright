import { describe, expect, it } from "bun:test";
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { memoryKeyring } from "../../../testing/memory-keyring";
import { DEMO_HELP_TEXT } from "../domain/demo";
import { runDemo } from "./demo";

function createDemoMockWorkspace(): WorkspaceStore {
  const files = new Map<string, string>([["/pkg/src/cli.ts", ""]]);
  return {
    home: "/tmp/demo-home",
    cwd: "/tmp/demo-cwd",
    packageRoot: "/pkg",
    env: {},
    receiptKeys: memoryKeyring(),
    runEvents: async () => [],
    appendText: async () => {},
    async readText(p) {
      return files.get(p) ?? null;
    },
    async writeText(p, c) {
      files.set(p, c);
    },
    async exists(p) {
      return files.has(p);
    },
    async listDir() {
      return [];
    },
    async remove(p) {
      files.delete(p);
    },
    async run(argv) {
      const cmd = argv[2] ?? "";
      if (cmd === "prove" && argv[3] === "--json") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ solver: "z3", verdict: "proved", proved: 6 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv.includes("--cve")) {
        return {
          exitCode: 2,
          stdout: JSON.stringify({ passed: false, exploitsFound: 1 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "guard" && argv[3] === "check") {
        return {
          exitCode: 2,
          stdout: JSON.stringify({ decision: "deny" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "guard" && argv[3] === "bft") {
        return {
          exitCode: 2,
          stdout: JSON.stringify({ verdict: "vetoed" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "escalate") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ tier: "auto_merge" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "agent-card") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ protocolVersion: "1.0.0" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "mcp-server") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ protocol: "mcp-2025-03-26", tools: ["a", "b", "c", "d", "e"] }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "spec") {
        if (argv[3] === "faithfulness") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ verdict: "FAITHFUL", faithfulnessPct: 100 }),
            stderr: "",
            timedOut: false,
          };
        }
        if (argv[3] === "clarity") {
          return {
            exitCode: 2,
            stdout: JSON.stringify({ verdict: "ASK_CLARIFICATION", entropyScore: 0.72 }),
            stderr: "",
            timedOut: false,
          };
        }
        if (argv[3] === "milestones") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ totalMilestones: 2 }),
            stderr: "",
            timedOut: false,
          };
        }
        return {
          exitCode: 2,
          stdout: JSON.stringify({
            solver: "z3",
            satisfiable: false,
            contradictingReqIds: ["REQ-001", "REQ-002"],
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "boundary") {
        if (argv[3] === "scope-check") {
          return {
            exitCode: 2,
            stdout: JSON.stringify({ allowed: false }),
            stderr: "",
            timedOut: false,
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ verdict: "ALLOW", layersPassed: 5 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "campaign") {
        if (argv[3] === "plan") {
          return {
            exitCode: 0,
            stdout: JSON.stringify({ valid: true, waves: [{ wave: 1 }] }),
            stderr: "",
            timedOut: false,
          };
        }
        return {
          exitCode: 0,
          stdout: JSON.stringify({ verdict: "PASS" }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "satisfix") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ verdict: "COMPLETE", coveragePct: 100 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "pcc" && argv[3] === "init") {
        return { exitCode: 0, stdout: "ok", stderr: "", timedOut: false };
      }
      if (cmd === "pcc" && argv[3] === "verify") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            verdict: "ALLOW_ZERO_HUMAN_MERGE",
            passedCount: 8,
            totalGates: 8,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "canary") {
        const isBad = argv.includes("4.5");
        return isBad
          ? {
              exitCode: 2,
              stdout: JSON.stringify({ action: "rollback_and_compile_invariant", nextStage: 0 }),
              stderr: "",
              timedOut: false,
            }
          : {
              exitCode: 0,
              stdout: JSON.stringify({ action: "advance", nextStage: 10 }),
              stderr: "",
              timedOut: false,
            };
      }
      if (cmd === "fuzz") {
        return {
          exitCode: 2,
          stdout: JSON.stringify({
            verdict: "CRASH_FOUND",
            findings: [{ minimizedInput: "%", originalLength: 4, minimizedLength: 1 }],
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "harness") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            report: { grade: "HIGH_TAX", effectiveCostMultiplier: 2.2 },
            actions: [{ id: "PRUNE_CACHE_PREFIX" }, { id: "PRUNE_READ_DEDUPE" }],
            projectedMultiplierAfterPrune: 1.2,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "guard" && argv[3] === "synthesize") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            guardFunctionName: "evaluateGuard_demo_billing_guard",
            proof: { verdict: "PROVED_BYPASS_FREE", rawOutput: "unsat" },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "dual-kernel") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ PASS: true, total: 15, tp: 9, tn: 6, fp: 0, fn: 0 }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "lean") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            audit: { theoremsAudited: 25, constructiveTheorems: 8 },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "bitvec") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            guardedAllSafe: true,
            bitBlastLrat: { verified: true, stepsChecked: 28 },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "binary") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ passed: true, selfTest: { total: 7 } }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "guard" && argv[3] === "sandbox") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            z3BpfProof: { proved: true, verdict: "PROVED_UNSAT", instructions: 46 },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "prove" && argv[3] === "tcb") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            executedUnderSeccompSandbox: true,
            attestation: { attested: true },
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "ops") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({ passed: true, safeProof: { proved: true }, breachCaught: true }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "data") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            piiIfcProved: true,
            piiLeakCaught: true,
            invariantsProved: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "iac") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            iacPolicyProved: true,
            hostileIacCaught: true,
            finopsRightSizingProved: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "supply-chain") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            elfHardened: true,
            hermeticSandboxProved: true,
            wotsReceiptVerified: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "migrate") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            dualVersionSqliteOk: true,
            expandContractProved: true,
            unsafeLockCaught: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "comply") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            mlGateApproved: true,
            ledgerConservationProved: true,
            controlsVerified: 4,
            wotsBundleVerified: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "protocol" && argv.includes("--inductive")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            leaseUnboundedProved: true,
            sagaUnboundedProved: true,
            unfencedRejectedInductively: true,
            lean4Verified: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "protocol") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            horizonSteps: 6,
            fencedLeaseProved: true,
            splitBrainCounterexampleCaught: true,
            distributedSagaProved: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "zk" && argv.includes("--circuit")) {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            pedersenBalanceProved: true,
            cdsBitRangeSloProved: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "zk") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            disclosedCount: 6,
            redactedLeafCount: 3,
            zeroConfidentialLeak: true,
            tamperRejected: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "runtime") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            rustGuardProved: true,
            driftDetectedCount: 3,
            z3RollbackQuorumProved: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "contract") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            safeEvolutionProved: true,
            breakingChangeCaught: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "mesh") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            verifiedRepos: 3,
            transitiveDependenciesChecked: 3,
            a2aHandoffVerified: true,
            tamperRejected: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "enclave") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            rfc6962InclusionProved: true,
            rfc6962ConsistencyProved: true,
            splitViewHistoryRewriteRejected: true,
            hardwareQuoteVerified: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "compose") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            safeMeshProved: true,
            retryStormRejected: true,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "chaos") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            invariantsSynthesized: 4,
          }),
          stderr: "",
          timedOut: false,
        };
      }
      if (cmd === "autopilot") {
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            passed: true,
            runId: "auto-demo-1",
            receiptDigest: "a".repeat(64),
          }),
          stderr: "",
          timedOut: false,
        };
      }
      return { exitCode: 1, stdout: "", stderr: "unexpected", timedOut: false };
    },
  };
}

describe("runDemo", () => {
  it("runs all 43 v18.0 verification stages and emits valid JSON report", async () => {
    const out: string[] = [];
    const code = await runDemo(["--json"], createDemoMockWorkspace(), {
      out: (t) => out.push(t),
      err: () => {},
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("")) as {
      passed: boolean;
      passedCount: number;
      totalCount: number;
    };
    expect(parsed.passed).toBe(true);
    expect(parsed.passedCount).toBe(43);
    expect(parsed.totalCount).toBe(43);
    // The help lists every stage, and the docs take their count from it (tools/docs/facts.ts).
    expect(DEMO_HELP_TEXT.match(/^ *\d+\. /gm)).toHaveLength(43);
  });
});
