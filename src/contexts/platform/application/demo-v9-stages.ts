/**
 * Shipwright v9.0 live demo stages (Pillars 1–6, ADR-0034) for `shipwright demo`.
 * Executes real CLI commands via `WorkspaceStore` + live F1 v9.0 domain engines.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import { selectBestEquivalentCandidate, verifyBehavioralEquivalence } from "../../intelligence";
import {
  type ExperienceNode,
  evaluateAntiInflationWeight,
  invalidateStaleExperienceNodes,
} from "../../learning";
import {
  assignCounterfactualCredit,
  buildMaintainerProfile,
  type CausalSpan,
  scorePrTasteAlignment,
} from "../../observability";
import type { DemoStageResult } from "../domain/demo";
import type { CliResolver } from "./demo-v7-stages";

const DEMO_HARNESS_TRACE = {
  runId: "demo-v9",
  turns: [
    {
      turn: 1,
      stage: "build",
      tool: "read",
      targetPath: "src/a.ts",
      promptTokens: 10000,
      cachedPromptTokens: 2000,
      completionTokens: 400,
      toolOutputTokens: 6000,
      costUsd: 0.4,
    },
    {
      turn: 2,
      stage: "build",
      tool: "read",
      targetPath: "src/a.ts",
      promptTokens: 10000,
      cachedPromptTokens: 2000,
      completionTokens: 400,
      toolOutputTokens: 1200,
      costUsd: 0.4,
      deadRetry: true,
    },
  ],
};

const DEMO_EXP_NODES: readonly ExperienceNode[] = [
  {
    id: "n-stale",
    topic: "auth",
    directive: "Old auth rule",
    polarity: "require",
    boundFile: "src/auth.ts",
    boundSymbols: ["verify"],
    boundBlobSha: "sha-old",
    status: "active",
    weight: 0.9,
    pairedTrials: {
      retrievedSurvived: 8,
      retrievedTotal: 10,
      baselineSurvived: 5,
      baselineTotal: 10,
    },
  },
  {
    id: "n-inflated",
    topic: "style",
    directive: "Unhelpful rule",
    polarity: "require",
    boundFile: "src/app.ts",
    boundSymbols: ["run"],
    boundBlobSha: "sha-live",
    status: "active",
    weight: 0.8,
    pairedTrials: {
      retrievedSurvived: 5,
      retrievedTotal: 10,
      baselineSurvived: 7,
      baselineTotal: 10,
    },
  },
];

const DEMO_SPANS: readonly CausalSpan[] = [
  {
    spanId: "plan",
    stage: "plan",
    actor: "planner",
    modelFamily: "claude",
    tool: "spec",
    targetPath: "spec.md",
    outcome: "ok",
    anomalyScore: 0.05,
  },
  {
    spanId: "build",
    parentSpanId: "plan",
    stage: "build",
    actor: "builder",
    modelFamily: "sonnet",
    tool: "patch",
    targetPath: "src/x.ts",
    outcome: "warn",
    anomalyScore: 0.8,
  },
  {
    spanId: "canary",
    parentSpanId: "build",
    stage: "canary",
    actor: "deployer",
    modelFamily: "det",
    tool: "rollout",
    targetPath: "prod",
    outcome: "error",
    anomalyScore: 0.4,
  },
];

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

export async function stageV9SweFuzz(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v9-fuzz", "v9 SWE-Fuzz Autonomous Fuzzer & Crash Minimizer", async () => {
    const res = await ws.run(await resolveArgv(ws, ["fuzz", "self-test", "--json"]), {
      timeoutMs: 20_000,
    });
    const data = parseJson(res.stdout);
    const first = (Array.isArray(data.findings) ? data.findings[0] : {}) as Record<string, unknown>;
    const passed =
      res.exitCode === 2 && data.verdict === "CRASH_FOUND" && first.minimizedInput === "..";
    return {
      passed,
      detail: `verdict=${String(data.verdict ?? "?")} minimized=${JSON.stringify(first.minimizedInput ?? "?")} (len ${String(first.originalLength ?? 0)}->${String(first.minimizedLength ?? 0)})`,
    };
  });
}

export async function stageV9HarnessTax(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v9-harness", "v9 HarnessTax Overhead Profiler & Auto-Pruner", async () => {
    const p = `${ws.home}/.shipwright/demo-v9-trace.json`;
    await ws.writeText(p, JSON.stringify(DEMO_HARNESS_TRACE));
    try {
      const res = await ws.run(await resolveArgv(ws, ["harness", "prune", "--file", p, "--json"]), {
        timeoutMs: 20_000,
      });
      const data = parseJson(res.stdout);
      const report = (data.report ?? {}) as Record<string, unknown>;
      const actions = Array.isArray(data.actions) ? data.actions : [];
      const passed =
        (res.exitCode === 0 || res.exitCode === 2) &&
        actions.length >= 2 &&
        Number(report.effectiveCostMultiplier ?? 0) > 1.25;
      return {
        passed,
        detail: `grade=${String(report.grade ?? "?")} mult=${String(report.effectiveCostMultiplier ?? "?")}x->${String(data.projectedMultiplierAfterPrune ?? "?")}x actions=${actions.length}`,
      };
    } finally {
      await ws.remove(p);
    }
  });
}

export async function stageV9ExpGraph(): Promise<DemoStageResult> {
  return timed("v9-expgraph", "v9 Anti-Inflation Code-Invalidated ExpGraph", async () => {
    const inv = invalidateStaleExperienceNodes(DEMO_EXP_NODES, {
      "src/auth.ts": "sha-new",
      "src/app.ts": "sha-live",
    });
    const inflatedNode = inv.nodes.find((n) => n.id === "n-inflated");
    const anti = inflatedNode ? evaluateAntiInflationWeight(inflatedNode) : null;
    const passed =
      inv.invalidatedIds.includes("n-stale") &&
      anti?.status === "demoted_inflated" &&
      anti.weight === 0;
    return {
      passed,
      detail: `invalidated=[${inv.invalidatedIds.join(",")}] antiInflation=${String(anti?.status ?? "?")} (lift=${String(anti?.lift ?? 0)})`,
    };
  });
}

export async function stageV9GuardSynthesize(
  ws: WorkspaceStore,
  resolveArgv: CliResolver,
): Promise<DemoStageResult> {
  return timed("v9-guard-z3", "v9 Z3 Machine-Checked Runtime Guard Synthesizer", async () => {
    const res = await ws.run(await resolveArgv(ws, ["guard", "synthesize", "--demo", "--json"]), {
      timeoutMs: 20_000,
    });
    const data = parseJson(res.stdout);
    const proof = (data.proof ?? {}) as Record<string, unknown>;
    const passed =
      res.exitCode === 0 && proof.verdict === "PROVED_BYPASS_FREE" && proof.rawOutput === "unsat";
    return {
      passed,
      detail: `fn=${String(data.guardFunctionName ?? "?")} z3=${String(proof.verdict ?? "?")} (${String(proof.rawOutput ?? "?")})`,
    };
  });
}

export async function stageV9BlameAndTom(): Promise<DemoStageResult> {
  return timed("v9-blame-tom", "v9 Counterfactual Multi-Agent Credit & ToM-SWE", async () => {
    const report = assignCounterfactualCredit("demo-inc", DEMO_SPANS, "canary");
    const profile = buildMaintainerProfile("shipwright", [
      {
        prId: "1",
        acceptedNamingStyle: "camel",
        maxPreferredDiffLines: 300,
        requiresAdrOnArchChange: true,
        rejectedPatterns: ["any-cast"],
      },
    ]);
    const taste = scorePrTasteAlignment(profile, {
      diffLines: 140,
      namingStyle: "camel",
      touchesArchitecture: true,
      includesAdr: true,
      detectedPatterns: [],
    });
    return {
      passed: report.rootCauseSpanId === "build" && taste.aligned && taste.score === 100,
      detail: `rootCause=${report.rootCauseSpanId} target=${report.recommendedFeedbackTarget} taste=${taste.score}/100`,
    };
  });
}

export async function stageV9AlphaEvolve(): Promise<DemoStageResult> {
  return timed("v9-alphaevolve", "v9 AlphaEvolve Equivalence-Proved Evolution", async () => {
    const base = (xs: readonly number[]) => [...xs].sort((a, b) => a - b)[xs.length - 1] ?? 0;
    const fastOk = (xs: readonly number[]) => xs.reduce((m, x) => (x > m ? x : m), xs[0] ?? 0);
    const fastBuggy = (xs: readonly number[]) => xs[0] ?? 0;
    const okEq = verifyBehavioralEquivalence(base, fastOk, [[], [4], [-3, 9, 2]]);
    const badEq = verifyBehavioralEquivalence(base, fastBuggy, [[], [4], [-3, 9, 2]]);
    const sel = selectBestEquivalentCandidate(
      [
        {
          id: "buggy-10x",
          label: "Fast buggy",
          equivalent: badEq.equivalent,
          checkedCases: badEq.checkedCount,
          latencyMs: 10,
          memoryKb: 128,
        },
        {
          id: "linear-max",
          label: "O(n) linear max",
          equivalent: okEq.equivalent,
          checkedCases: okEq.checkedCount,
          latencyMs: 35,
          memoryKb: 200,
        },
      ],
      { latencyMs: 100, memoryKb: 256 },
    );
    return {
      passed: sel.winnerId === "linear-max" && !badEq.equivalent && okEq.equivalent,
      detail: `winner=${String(sel.winnerId)} vetoed=buggy-10x speedup=${String(sel.evaluations.find((e) => e.id === "linear-max")?.speedupRatio ?? 0)}x`,
    };
  });
}
