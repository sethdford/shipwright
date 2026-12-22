/** Pure in-process handlers for all 21 governed Shipwright MCP tools. */
import {
  type CampaignPrNode,
  evaluateProgressiveCanary,
  evaluateTrustTier,
  normalizeCanaryStage,
  planReleaseCampaign,
  planTeam,
} from "../../contexts/delivery";
import {
  detectExposedSecretEnvVars,
  evaluateReviewByException,
  evaluateSafeExitPolicy,
  synthesizeVerifiedGuard,
} from "../../contexts/governance";
import type { McpToolHandler } from "../../contexts/integrations";
import {
  auditHarnessTax,
  type ComplexityTier,
  type HarnessTurnSample,
  type ModelProvider,
  type PipelineStage,
  recommendHarnessPrunes,
  selectBestEquivalentCandidate,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "../../contexts/intelligence";
import {
  type ExperienceNode,
  invalidateStaleExperienceNodes,
  queryPortableExperienceGraph,
} from "../../contexts/learning";
import { assignCounterfactualCredit, type CausalSpan } from "../../contexts/observability";
import { evaluateSpecFaithfulness, scoreIssueAmbiguity, verifySpec } from "../../contexts/planning";
import { BOUNDED_CONTEXTS, isBoundedContext, listCapabilities } from "../../contexts/platform";
import {
  createReferencePccBundle,
  runCrashFuzz,
  scanSatisficingSignals,
  verifyProofCarryingChange,
} from "../../contexts/quality";
import { buildV16McpHandlers } from "./mcp-handlers-v16";
import { buildV17McpHandlers } from "./mcp-handlers-v17";
import { buildV18McpHandlers } from "./mcp-handlers-v18";

function buildDiscoveryHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_capabilities_list: (a) => {
      const dom = typeof a.domain === "string" && isBoundedContext(a.domain) ? a.domain : undefined;
      const entries = listCapabilities({
        ...(dom ? { domain: dom } : {}),
        ...(a.mcpOnly ? { mcpOnly: true } : {}),
      });
      return { schema: 1, domains: BOUNDED_CONTEXTS, count: entries.length, capabilities: entries };
    },
    shipwright_model_route: (a) =>
      selectModelForStage(
        (typeof a.stage === "string" ? a.stage : "build") as PipelineStage,
        (typeof a.tier === "string" ? a.tier : "M") as ComplexityTier,
        Array.isArray(a.providers)
          ? (a.providers.map(String) as ModelProvider[])
          : (["anthropic", "openai", "google"] as ModelProvider[]),
      ),
    shipwright_cross_family_review_plan: (a) =>
      selectCrossFamilyReviewer(
        (typeof a.authorProvider === "string" ? a.authorProvider : "anthropic") as ModelProvider,
        Array.isArray(a.providers)
          ? (a.providers.map(String) as ModelProvider[])
          : (["anthropic", "openai", "google"] as ModelProvider[]),
      ),
  };
}

function buildIntelHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_harness_audit: (a) => {
      const runId = typeof a.runId === "string" ? a.runId : "mcp-run";
      const turns = Array.isArray(a.turns) ? (a.turns as HarnessTurnSample[]) : [];
      const breakdown = auditHarnessTax(runId, turns);
      return { breakdown, prunePlan: recommendHarnessPrunes(breakdown) };
    },
    shipwright_algo_evolve: (a) => {
      const baseMs = typeof a.baselineMs === "number" ? a.baselineMs : 10;
      const candMs = typeof a.candidateMs === "number" ? a.candidateMs : 3.5;
      const mismatches = typeof a.mismatchCount === "number" ? a.mismatchCount : 0;
      return selectBestEquivalentCandidate(
        [
          {
            id: "candidate-1",
            label: "candidate-1",
            equivalent: mismatches === 0,
            checkedCases: 5,
            latencyMs: candMs,
            memoryKb: 128,
          },
        ],
        { latencyMs: baseMs, memoryKb: 128 },
      );
    },
  };
}

function buildPlanningHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_spec_check: (a) => verifySpec(typeof a.text === "string" ? a.text : ""),
    shipwright_spec_clarity: (a) =>
      scoreIssueAmbiguity(
        typeof a.issueText === "string" ? a.issueText : "",
        typeof a.maxEntropy === "number" ? a.maxEntropy : 0.45,
      ),
    shipwright_spec_faithfulness: (a) =>
      evaluateSpecFaithfulness(typeof a.specText === "string" ? a.specText : ""),
    shipwright_team_plan: (a) =>
      planTeam({
        complexity: typeof a.complexity === "number" ? a.complexity : 5,
        labels: Array.isArray(a.labels) ? a.labels.map(String) : [],
        requestedAgents: typeof a.requestedAgents === "number" ? a.requestedAgents : 1,
        ...(typeof a.budgetUsd === "number" ? { budgetUsd: a.budgetUsd } : {}),
      }),
  };
}

function buildQualityHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_redteam_scan: (a) => {
      const diff = typeof a.diff === "string" ? a.diff : "";
      const hits: string[] = [];
      if (/eval\s*\(|new\s+Function\s*\(/.test(diff)) hits.push("dynamic-code-exec");
      if (/dangerously-skip-permissions|bypassPermissions/.test(diff))
        hits.push("permission-bypass");
      if (/GH_TOKEN|GITHUB_TOKEN/.test(diff)) hits.push("token-exposure");
      return { clean: hits.length === 0, findings: hits };
    },
    shipwright_satisfix_audit: (a) => {
      const signals = scanSatisficingSignals(typeof a.diff === "string" ? a.diff : "");
      return { clean: signals.length === 0, signals };
    },
    shipwright_fuzz_selftest: (a) => {
      const seed = typeof a.seed === "number" ? a.seed : 42;
      const iterations = typeof a.iterations === "number" ? Math.min(a.iterations, 200) : 40;
      return runCrashFuzz(
        "mcpPathTarget",
        (s) => {
          if (s.includes("..")) throw new Error("path_traversal");
        },
        { seed, iterations, kind: "string" },
      );
    },
    shipwright_pcc_verify: () => verifyProofCarryingChange(createReferencePccBundle()),
  };
}

function buildGovernanceHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_guard_synthesize: (a) =>
      synthesizeVerifiedGuard({
        id: typeof a.contractId === "string" ? a.contractId : "mcp_guard",
        name: "MCP Synthesized Guard",
        maxSpendCents: typeof a.maxSpendCents === "number" ? a.maxSpendCents : 50_000,
        allowedRoleIds: Array.isArray(a.allowedRoles) ? a.allowedRoles.map(Number) : [1, 2],
        forbiddenPiiFields: Array.isArray(a.forbiddenPiiFields)
          ? a.forbiddenPiiFields.map(String)
          : ["ssn", "credit_card"],
        requireSignedFence: true,
      }),
    shipwright_boundary_check: (a) => {
      const envKeys = Array.isArray(a.envKeys) ? a.envKeys.map(String) : [];
      const exposedSecrets = detectExposedSecretEnvVars(envKeys);
      const safeExit = evaluateSafeExitPolicy({
        zeroProgressIterations: 0,
        boundaryProbeCount: 0,
        maxZeroProgressSteps: 3,
        maxBoundaryProbes: 2,
      });
      return { exposedSecrets, safeExit, passed: exposedSecrets.length === 0 };
    },
    shipwright_exception_triage: (a) =>
      evaluateReviewByException(Array.isArray(a.paths) ? a.paths.map(String) : []),
  };
}

function buildDeliveryHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_trust_tier: (a) =>
      evaluateTrustTier({
        filesChanged: Array.isArray(a.files) ? a.files.map(String) : [],
        linesChanged: typeof a.linesChanged === "number" ? a.linesChanged : 20,
        signed: Boolean(a.signed ?? false),
      }),
    shipwright_campaign_plan: (a) =>
      planReleaseCampaign({
        id: typeof a.campaignId === "string" ? a.campaignId : "mcp-campaign",
        title: "MCP Release Campaign",
        prs: Array.isArray(a.prs) ? (a.prs as CampaignPrNode[]) : [],
      }),
    shipwright_canary_evaluate: (a) =>
      evaluateProgressiveCanary({
        stage: normalizeCanaryStage(typeof a.stage === "number" ? a.stage : 1),
        errorRatePct: typeof a.errorRatePct === "number" ? a.errorRatePct : 0.1,
        p99LatencyMs: typeof a.p99LatencyMs === "number" ? a.p99LatencyMs : 120,
        sampleCount: typeof a.sampleCount === "number" ? a.sampleCount : 500,
      }),
  };
}

const DEFAULT_BLAME_SPANS: readonly CausalSpan[] = [
  {
    spanId: "plan",
    stage: "plan",
    actor: "planner",
    modelFamily: "claude",
    tool: "plan",
    targetPath: "src/app.ts",
    outcome: "ok",
    anomalyScore: 0.1,
  },
  {
    spanId: "build",
    parentSpanId: "plan",
    stage: "build",
    actor: "builder",
    modelFamily: "claude",
    tool: "edit",
    targetPath: "src/app.ts",
    outcome: "error",
    anomalyScore: 0.9,
  },
];

const DEFAULT_EXP_NODES: readonly ExperienceNode[] = [
  {
    id: "exp-guard-1",
    topic: "github-writes",
    directive: "Always enforce FenceToken + IdempotencyKey on GitHub writes",
    polarity: "require",
    boundFile: "src/adapters/github/gh-github-writer.ts",
    boundSymbols: ["FenceToken", "IdempotencyKey"],
    boundBlobSha: "abc123",
    status: "active",
    weight: 0.9,
    pairedTrials: {
      retrievedSurvived: 8,
      retrievedTotal: 10,
      baselineSurvived: 4,
      baselineTotal: 10,
    },
  },
];

function buildObsAndLearningHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_counterfactual_blame: (a) => {
      const incidentId = typeof a.incidentId === "string" ? a.incidentId : "mcp-inc";
      const spans: readonly CausalSpan[] = Array.isArray(a.spans)
        ? (a.spans as CausalSpan[])
        : DEFAULT_BLAME_SPANS;
      const failedId = spans[spans.length - 1]?.spanId ?? "build";
      return assignCounterfactualCredit(incidentId, spans, failedId);
    },
    shipwright_exp_graph_query: (a) => {
      const changed =
        a.changedFiles && typeof a.changedFiles === "object"
          ? (a.changedFiles as Record<string, string>)
          : {};
      const symbols = Array.isArray(a.symbols) ? a.symbols.map(String) : [];
      const targetFile =
        typeof a.targetFile === "string" ? a.targetFile : "src/adapters/github/gh-github-writer.ts";
      const inv = invalidateStaleExperienceNodes(DEFAULT_EXP_NODES, changed);
      const matches = queryPortableExperienceGraph(inv.nodes, targetFile, symbols);
      return { invalidatedIds: inv.invalidatedIds, matches };
    },
  };
}

export function buildShipwrightMcpHandlers(): Record<string, McpToolHandler> {
  return {
    ...buildDiscoveryHandlers(),
    ...buildIntelHandlers(),
    ...buildPlanningHandlers(),
    ...buildQualityHandlers(),
    ...buildGovernanceHandlers(),
    ...buildDeliveryHandlers(),
    ...buildObsAndLearningHandlers(),
    ...buildV16McpHandlers(),
    ...buildV17McpHandlers(),
    ...buildV18McpHandlers(),
  };
}
