/**
 * Shipwright v8.0 live demo stages (Pillars 1–6, ADR-0033) for `shipwright demo`.
 * Executes real CLI commands via `WorkspaceStore` + live F1 crypto/selective engines.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  computeSelectiveEconomics,
  decideSelectiveVerification,
  generatePqWotsKeypair,
  rankCandidateActionsTwoStage,
  sha256Hex,
  signHybridReceipt,
  verifyHybridReceipt,
} from "../../delivery";
import { compileTracesToBehavioralRules } from "../../learning";
import type { DemoStageResult } from "../domain/demo";
import type { CliResolver } from "./demo-v7-stages";

async function timed(
  id: string,
  title: string,
  fn: () => Promise<{ readonly passed: boolean; readonly detail: string }>,
): Promise<DemoStageResult> {
  const start = Date.now();
  const { passed, detail } = await fn();
  return { id, title, passed, durationMs: Math.max(1, Date.now() - start), detail };
}

function parseJson(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function stageV8SpecFaithfulness(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v8-faithful", "v8 4-Bucket Spec Faithfulness Gate (Verus-SpecGym)", async () => {
    const p = `${ws.home}/.shipwright/demo-v8-spec.md`;
    await ws.writeText(p, "# Rate Limit\n- REQ-001: requests_per_min must be <= 100\n");
    try {
      const res = await ws.run(
        await resolveArgv(ws, ["spec", "faithfulness", "--file", p, "--json"]),
        {
          timeoutMs: 20_000,
        },
      );
      const data = parseJson(res.stdout);
      const passed = res.exitCode === 0 && data.verdict === "FAITHFUL";
      return {
        passed,
        detail: `verdict=${String(data.verdict ?? "?")} faithfulness=${String(data.faithfulnessPct ?? 0)}%`,
      };
    } finally {
      await ws.remove(p);
    }
  });
}

export async function stageV8PasacBoundary(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v8-pasac", "v8 5-Layer PASAC Boundary Assurance Stack", async () => {
    const okRes = await ws.run(
      await resolveArgv(ws, ["boundary", "verify", "--env-keys", "PATH,HOME", "--json"]),
      { timeoutMs: 15_000 },
    );
    const denyRes = await ws.run(
      await resolveArgv(ws, [
        "boundary",
        "scope-check",
        "--kind",
        "publish",
        "--target",
        "npm-pkg",
        "--json",
      ]),
      { timeoutMs: 15_000 },
    );
    const okData = parseJson(okRes.stdout);
    const passed = okRes.exitCode === 0 && okData.verdict === "ALLOW" && denyRes.exitCode === 2;
    return {
      passed,
      detail: `env=${String(okData.verdict ?? "?")} (${String(okData.layersPassed ?? 0)}/5) | unauthorized publish blocked (exit=${denyRes.exitCode})`,
    };
  });
}

const SELECTIVE_DEMO_STEP = {
  id: "step-sec",
  kind: "edit" as const,
  targetPaths: ["src/contexts/governance/domain/auth.ts"],
  linesDeleted: 8,
  touchesPublicApi: true,
  afterTestFailure: true,
  summary: "Harden token verify",
};

const SELECTIVE_DEMO_CANDIDATES = [
  {
    id: "bad",
    kind: "edit" as const,
    targetPaths: ["src/auth.ts"],
    linesDeleted: 2,
    touchesPublicApi: false,
    afterTestFailure: true,
    summary: "Breaks tests",
    testsPassing: false,
  },
  {
    id: "good",
    kind: "edit" as const,
    targetPaths: ["src/auth.ts"],
    linesDeleted: 4,
    touchesPublicApi: false,
    afterTestFailure: true,
    summary: "Clean fix",
    testsPassing: true,
    specAlignmentScore: 0.95,
  },
];

const CAMPAIGN_DEMO_MANIFEST = {
  id: "demo-rel-v8",
  title: "v8 Demo Campaign",
  prs: [
    {
      id: "pr-1",
      title: "Schema",
      dependsOn: [],
      ownedPaths: ["src/a.ts"],
      exportedContracts: ["TokV2"],
      consumedContracts: [],
    },
    {
      id: "pr-2",
      title: "Consumer",
      dependsOn: ["pr-1"],
      ownedPaths: ["src/b.ts"],
      exportedContracts: [],
      consumedContracts: ["TokV2"],
    },
  ],
};

export async function stageV8SelectiveVerifier(): Promise<DemoStageResult> {
  return timed(
    "v8-selective",
    "v8 SWE-Verifier Selective Step Gate (<5% Micro-Branch)",
    async () => {
      const dec = decideSelectiveVerification(SELECTIVE_DEMO_STEP, {
        totalSteps: 50,
        verifiedSteps: 1,
      });
      const ranked = rankCandidateActionsTwoStage(SELECTIVE_DEMO_CANDIDATES, {
        afterTestFailure: true,
        touchesSecurity: true,
      });
      const econ = computeSelectiveEconomics(100, 4, 3, 4.19);
      const passed =
        dec.shouldBranch && ranked.winner?.id === "good" && econ.selectiveCostMultiplier <= 1.1;
      return {
        passed,
        detail: `branch=${dec.branchCount}x winner=${ranked.winner?.id ?? "none"} cost=${econ.selectiveCostMultiplier}x vs ${econ.bestOfNCostMultiplier}x (${econ.costSavingsPct}% saved)`,
      };
    },
  );
}

export async function stageV8SgvrClarity(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v8-sgvr", "v8 SGVR Milestones & Active Ambiguity Entropy Gate", async () => {
    const ip = `${ws.home}/.shipwright/demo-v8-vague.md`;
    const pp = `${ws.home}/.shipwright/demo-v8-plan.md`;
    await ws.writeText(ip, "Make the API fast and clean, handle errors properly, TBD.");
    await ws.writeText(pp, "# Plan\n- [ ] Compile Z3 spec\n- [ ] Run unit tests\n");
    try {
      const cRes = await ws.run(
        await resolveArgv(ws, ["spec", "clarity", "--file", ip, "--json"]),
        { timeoutMs: 15_000 },
      );
      const mRes = await ws.run(
        await resolveArgv(ws, ["spec", "milestones", "--file", pp, "--json"]),
        { timeoutMs: 15_000 },
      );
      const cData = parseJson(cRes.stdout);
      const mData = parseJson(mRes.stdout);
      const passed =
        cRes.exitCode === 2 && cData.verdict === "ASK_CLARIFICATION" && mRes.exitCode === 0;
      return {
        passed,
        detail: `clarity=${String(cData.verdict ?? "?")} (entropy=${String(cData.entropyScore ?? "?")}) | milestones=${String(mData.totalMilestones ?? 0)}`,
      };
    } finally {
      await ws.remove(ip);
      await ws.remove(pp);
    }
  });
}

export async function stageV8ReleaseCampaign(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v8-campaign", "v8 SWE-EVO Multi-PR Release Campaign Engine", async () => {
    const cp = `${ws.home}/.shipwright/demo-v8-campaign.json`;
    await ws.writeText(cp, JSON.stringify(CAMPAIGN_DEMO_MANIFEST));
    try {
      const pRes = await ws.run(
        await resolveArgv(ws, ["campaign", "plan", "--file", cp, "--json"]),
        { timeoutMs: 15_000 },
      );
      const vRes = await ws.run(
        await resolveArgv(ws, ["campaign", "verify", "--file", cp, "--json"]),
        { timeoutMs: 15_000 },
      );
      const pData = parseJson(pRes.stdout);
      const vData = parseJson(vRes.stdout);
      const waves = Array.isArray(pData.waves) ? pData.waves.length : 0;
      const passed = pRes.exitCode === 0 && vRes.exitCode === 0 && vData.verdict === "PASS";
      return {
        passed,
        detail: `waves=${waves} contracts=${String(vData.verdict ?? "?")} (disjoint-path isolation active)`,
      };
    } finally {
      await ws.remove(cp);
    }
  });
}

export async function stageV8SocraticAndPq(): Promise<DemoStageResult> {
  return timed(
    "v8-socratic-pq",
    "v8 Socratic Trace Rules + Hybrid Post-Quantum Receipt",
    async () => {
      const compiled = compileTracesToBehavioralRules([
        {
          traceId: "demo-1",
          source: "cegar",
          category: "spec-weakening",
          summary: "Relaxed quota ceiling",
          offendingPattern: "limit > 100",
          targetPath: "src/quota.ts",
          severity: "critical",
        },
      ]);
      const kp = generatePqWotsKeypair("shipwright-v8-demo-seed");
      const digest = sha256Hex("demo-pcc-receipt:ALLOW_ZERO_HUMAN_MERGE");
      const env = signHybridReceipt(digest, kp, {
        publicKeyHex: "a".repeat(64),
        signatureHex: "b".repeat(128),
      });
      const ok = verifyHybridReceipt(digest, env);
      const tampered = verifyHybridReceipt((digest[0] === "0" ? "1" : "0") + digest.slice(1), env);
      const passed = compiled.uniqueRules === 1 && ok.valid && !tampered.valid;
      return {
        passed,
        detail: `socraticRules=${compiled.uniqueRules} | hybrid_pq_v1=${ok.chainsChecked} WOTS-SHA256 chains verified & tamper-rejected`,
      };
    },
  );
}
