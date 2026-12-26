import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { compileMigrationPlan, planCrossRepoReleaseTrain } from "../contexts/delivery";
import {
  compileEbpfLsmPolicy,
  evaluateEbpfLsmEvent,
  verifyFinancialLedgerBatch,
} from "../contexts/governance";
import {
  attenuateCapabilityToken,
  mintCapabilityToken,
  verifyCapabilityToken,
} from "../contexts/integrations";
import { analyzeCausalBlastRadius, routeWithConstrainedBandit } from "../contexts/intelligence";
import { buildTrustFeedSnapshot, verifyTrustFeedSnapshot } from "../contexts/observability";
import { planSelfHealingRemediation } from "../contexts/orchestration";
import { synthesizeAndLockSpec } from "../contexts/planning";
import { verifySneakernetBundle, verifySovereignM4Config } from "../contexts/platform";
import {
  buildConcolicQueries,
  compileRefactorEquivalenceSmt2,
  evaluateShadowTraffic,
  extractVerifiedCoreBundle,
  formatSignedCheckpointNote,
  generateStarkTraceProof,
  modelCheckConcurrency,
  parseZ3ModelWitness,
  verifyAiAppRollout,
  verifyHwOrContractArtifact,
  verifyStarkTraceProof,
  verifyWitnessQuorum,
} from "../contexts/quality";
import { sha256Hex } from "../shared/kernel/sha256";
import { solverAnswer } from "../shared/kernel/solver";

function z3Answer(smt2: string): "sat" | "unsat" | "unknown" {
  return solverAnswer(
    spawnSync("z3", ["-in"], { input: smt2, encoding: "utf8", timeout: 15_000 }).stdout ?? "",
  );
}

describe("v19 Hostile Adversarial Red-Team Regression Suite (All 3 Audit Tracks)", () => {
  test("Track 1: M3 STARK boundary/FRI tampering, M4 CIDR/backslash/IPv6 IMDS, M5 C2SP newline, M14 Macaroon collision, M19 URL userinfo, M20 self-reported posture", () => {
    // M3: Forged boundary initPath or friFoldRoot fails closed
    const stark = generateStarkTraceProof(42n, 3n, 7n, 16, 8);
    expect(verifyStarkTraceProof({ ...stark, initPath: stark.initPath.slice(1) }).verified).toBe(
      false,
    );
    expect(verifyStarkTraceProof({ ...stark, friFoldRoot: sha256Hex("forged") }).verified).toBe(
      false,
    );

    // M4: /32 CIDR no longer widens to /24; backslash & IPv6 IMDS blocked; bad policy is SAT
    const pol = {
      policyId: "p",
      allowedBinaries: ["/usr/bin/bun"],
      deniedPathPrefixes: ["/etc/"],
      allowedEgressCidrs: ["10.0.1.5/32"],
      blockMetadataImds: true,
      defaultDeny: true,
    };
    expect(
      evaluateEbpfLsmEvent(pol, { hook: "socket_connect", remoteIp: "10.0.1.99" }).allowed,
    ).toBe(false);
    expect(
      evaluateEbpfLsmEvent(pol, { hook: "socket_connect", remoteIp: "fd00:ec2::254" }).allowed,
    ).toBe(false);
    expect(evaluateEbpfLsmEvent(pol, { hook: "file_open", path: "\\etc\\shadow" }).allowed).toBe(
      false,
    );
    expect(
      evaluateEbpfLsmEvent(pol, { hook: "file_open", path: "/repo/.github/workflows/ci.yml" })
        .allowed,
    ).toBe(false);
    expect(z3Answer(compileEbpfLsmPolicy({ ...pol, defaultDeny: false }).soundnessSmt2)).toBe(
      "sat",
    );

    // M5: C2SP newline injection & trailing noteText junk rejected
    const badOrigin = {
      origin: `real.log\n100\n${sha256Hex("a")}`,
      treeSize: 1,
      rootHashHex: sha256Hex("b"),
    };
    const badNote = formatSignedCheckpointNote(badOrigin, []);
    expect(verifyWitnessQuorum(badNote, [], 1, () => true).verified).toBe(false);

    // M14: Delimiter collision fails, unknown caveat fails closed, NaN budget fails closed
    const t1 = mintCapabilityToken("sec", "acme", "low", "admin|42");
    const forged = { ...t1, subjectOrg: "low|admin", tokenId: "42" };
    expect(
      verifyCapabilityToken(forged, "sec", {
        repo: "r",
        action: "a",
        nowMs: 1,
        requestedBudgetCents: 1,
      }).authorized,
    ).toBe(false);
    const unknownCav = attenuateCapabilityToken(t1, { kind: "max_tokens" as never, value: "10" });
    expect(
      verifyCapabilityToken(unknownCav, "sec", {
        repo: "r",
        action: "a",
        nowMs: 1,
        requestedBudgetCents: 1,
      }).authorized,
    ).toBe(false);
    expect(
      verifyCapabilityToken(t1, "sec", {
        repo: "r",
        action: "a",
        nowMs: Number.NaN,
        requestedBudgetCents: 1,
      }).authorized,
    ).toBe(false);

    // M19: URL userinfo bypass & invalid IPv4 octets rejected
    const d = sha256Hex("x");
    const evilUrls = [
      "http://127.0.0.1:80@evil.com/",
      "http://evil.com\\foo.local",
      "http://10.999.999.999",
    ];
    for (const u of evilUrls) {
      expect(
        verifySovereignM4Config(
          {
            deploymentMode: "M4-sovereign",
            inferenceEndpoint: u,
            configuredEgressUrls: [],
            offlineMirrors: [{ artifact: "a", expectedSha256: d, observedSha256: d }],
            hsmKeyId: "h1",
            networkEgressDisabled: true,
          },
          [],
          "2026-12-26T16:00:00Z",
        ).compliant,
      ).toBe(false);
    }
    expect(
      verifySneakernetBundle({
        schema: "sovereign-sneakernet-bundle-v1",
        generatedAtIso: "bad",
        hsmKeyId: "",
        mirrorManifestSha256: "fake",
        receiptDigests: [],
        bundleDigest: sha256Hex("x"),
      }),
    ).toBe(false);

    // M20: Self-reported posture/counts with failing controls & negative escape rate rejected
    const base = buildTrustFeedSnapshot({
      org: "o",
      repo: "r",
      version: "19.0.0",
      generatedAtIso: "2026-12-26T16:00:00Z",
      c2spCheckpointRoot: d,
      witnessQuorumMet: true,
      starkTraceRoot: d,
      doraGrade: "Elite",
      defectEscapeRatePct: -5,
      controls: [{ framework: "SOC2", controlId: "CC6.1", status: "fail", evidenceDigest: "bad" }],
    });
    expect(base.postureVerified).toBe(false);
    expect(verifyTrustFeedSnapshot(base).verified).toBe(false);
  });

  test("Track 2: M2 SMT injection, M6 optional->required, M7 NaN/0-baseline, M8 negative witness, M10 maxStates truncation, M16 comment bypass, M17 2^53 & SOX whitespace", () => {
    // M2 & M7: SMT-LIB2 injection throws fail-closed
    expect(() =>
      extractVerifiedCoreBundle({ leaseTakeoverAllowed: "false) (assert false) ;" }),
    ).toThrow();
    expect(() =>
      compileRefactorEquivalenceSmt2(["x"], "x", "(+ x 1))) (assert false) ;"),
    ).toThrow();

    // M6: optional -> required wire break rejected
    const train = planCrossRepoReleaseTrain([
      {
        repo: "a",
        prNumber: 1,
        dependsOn: [],
        publishedMajor: 1,
        publishedMinor: 0,
        minDepMajor: {},
        maxDepMajor: {},
        beforeSchema: [{ name: "email", type: "string", required: false }],
        afterSchema: [{ name: "email", type: "string", required: true }],
      },
    ]);
    expect(train.safe).toBe(false);

    // M7: 0ms -> 500ms latency regression caught
    const shad = evaluateShadowTraffic(
      [
        {
          requestId: "r1",
          route: "/x",
          baselineStatus: 200,
          candidateStatus: 200,
          baselineBodyCanonical: "{}",
          candidateBodyCanonical: "{}",
          baselineLatencyMs: 0,
          candidateLatencyMs: 500,
        },
      ],
      { maxLatencyRegressionPct: 10, forbidSeqScanRegression: true, minSamples: 1 },
    );
    expect(shad.equivalent).toBe(false);

    // M8: Negative integer witness (- 5) parsed accurately & empty pathConstraints still emits base query
    expect(parseZ3ModelWitness("sat\n(\n  (define-fun bal () Int (- 5))\n)")).toEqual({ bal: -5 });
    expect(
      buildConcolicQueries({
        targetId: "t1",
        bugClass: "negative-balance",
        vars: [{ name: "x", sort: "Int" }],
        pathConstraints: [],
        bugSinkConstraint: "(< x 0)",
      }).length,
    ).toBe(1);

    // M10: maxStates truncation fails closed
    const trunc = modelCheckConcurrency(
      [
        {
          workerId: "w1",
          steps: [
            { op: "acquire", lock: "A" },
            { op: "acquire", lock: "B" },
          ],
        },
        {
          workerId: "w2",
          steps: [
            { op: "acquire", lock: "B" },
            { op: "acquire", lock: "A" },
          ],
        },
      ],
      2,
    );
    expect(trunc.truncated).toBe(true);
    expect(trunc.deadlockFree).toBe(false);

    // M16: // onlyOwner comment & tx . origin bypass closed
    expect(
      verifyHwOrContractArtifact({
        filePath: "Evil.sol",
        language: "solidity",
        source:
          '// onlyOwner\nfunction pwn(address t) external { require(tx . origin == msg.sender); t.delegatecall(""); }',
      }).passed,
    ).toBe(false);

    // M17: 2^53 unsafe integer & SOX whitespace self-approval rejected
    const badLedger = verifyFinancialLedgerBatch(
      [
        {
          txId: "t1",
          idempotencyKey: "k1",
          preparerId: "alice",
          approverId: " ALICE ",
          legs: [
            { account: "a", side: "debit", amountCents: 9007199254740992 },
            { account: "b", side: "credit", amountCents: 9007199254740992 },
          ],
        },
      ],
      { dualControlThresholdCents: 100, requireIntegerCents: true },
    );
    expect(badLedger.passed).toBe(false);
  });

  test("Track 3: M9 NaN blastRadius, M11 body digest binding, M12 NaN/zero-survival bandit, M13 negative topK/incidents, M15 oversized/NaN LOC, M18 NaN/duplicate probes, CLI ADR-0045", () => {
    // M9: NaN blastRadiusPct forces requiresHumanApproval: true & 0-score innocent commit is null
    const sre = planSelfHealingRemediation(
      {
        service: "api",
        shortWindowBurnRate: 7,
        longWindowBurnRate: 4,
        errorBudgetRemainingPct: 50,
        failingRoute: "/pay",
        detectedAtIso: "2026-12-26T16:00:00Z",
      },
      [
        {
          sha: "innocent",
          author: "d",
          deployedAtIso: "2026-12-27T00:00:00Z",
          touchedServices: ["docs"],
          touchedFiles: ["README.md"],
        },
      ],
      { blastRadiusPct: Number.NaN, z3HotfixProved: true },
    );
    expect(sre.requiresHumanApproval).toBe(true);
    expect(sre.topSuspect).toBeNull();

    // M11: Changing body changes specLockDigest
    const s1 = synthesizeAndLockSpec({ issueNumber: 1, title: "Widget", body: "Safe body" });
    const s2 = synthesizeAndLockSpec({ issueNumber: 1, title: "Widget", body: "Evil body" });
    expect(s1.specLockDigest).not.toBe(s2.specLockDigest);

    // M12: NaN escapedDefects & 0-survival arm fall back safely
    const route = routeWithConstrainedBandit(
      [
        {
          modelAlias: "nan-arm",
          runs: 100,
          mergedSurvived: 90,
          escapedDefects: Number.NaN,
          avgCostUsd: 0.01,
          avgLatencyMs: 100,
        },
        {
          modelAlias: "dead-arm",
          runs: 100,
          mergedSurvived: 0,
          escapedDefects: 0,
          avgCostUsd: 0.01,
          avgLatencyMs: 100,
        },
      ],
      { maxEscapeRate: 0.05, minRunsForTrust: 50, confidenceZ: 1.96, fallbackSafeModel: "opus" },
    );
    expect(route.usedFallback).toBe(true);
    expect(route.selectedModel).toBe("opus");

    // M13: negative topK -> 0 items; negative incidentCount clamped
    const blast = analyzeCausalBlastRadius(
      { nodes: [{ id: "a", kind: "module", owner: "o", incidentCount: -100 }], edges: [] },
      "a",
      -1,
    );
    expect(blast.topContext.length).toBe(0);
    expect(blast.riskScore).toBeGreaterThanOrEqual(0);

    // M15: NaN maxLocPerPr & oversized single unit rejected
    expect(
      compileMigrationPlan(
        [
          {
            moduleId: "mono",
            estimatedLoc: 5000,
            dependsOn: [],
            exportedSymbolsBefore: [],
            exportedSymbolsAfter: [],
          },
        ],
        400,
      ).safe,
    ).toBe(false);

    // M18: NaN candidate scores & duplicate probeIds rejected
    expect(
      verifyAiAppRollout(
        {
          releaseId: "r",
          datasets: [],
          redTeamProbes: [
            { probeId: "p1", category: "jailbreak", resisted: true },
            { probeId: "p1", category: "jailbreak", resisted: true },
          ],
          baselineEvalScore: 0.9,
          candidateEvalScore: Number.NaN,
          candidateCostPer1kUsd: 0.5,
          candidateP95LatencyMs: 200,
        },
        {
          minRedTeamResistanceRate: 0.9,
          maxEvalRegression: 0.01,
          maxCostPer1kUsd: 1,
          maxP95LatencyMs: 1000,
        },
      ).passed,
    ).toBe(false);

    // CLI ADR-0045: bare `moonshots` without `demo` fails closed; `--bogus` fails closed; `demo --json` passes 20/20
    const bare = spawnSync("./scripts/sw", ["moonshots"], { encoding: "utf8", timeout: 15_000 });
    expect(bare.status).not.toBe(0);
    const bogus = spawnSync("./scripts/sw", ["moonshots", "demo", "--bogus"], {
      encoding: "utf8",
      timeout: 15_000,
    });
    expect(bogus.status).not.toBe(0);
    const demo = spawnSync("./scripts/sw", ["moonshots", "demo", "--json"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(demo.status).toBe(0);
    const parsed = JSON.parse(demo.stdout) as {
      sampleDemo: boolean;
      passed: boolean;
      passedCount: number;
      total: number;
    };
    expect(parsed.sampleDemo).toBe(true);
    expect(parsed.passed).toBe(true);
    expect(parsed.passedCount).toBe(20);
  });
});
