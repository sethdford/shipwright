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
  fuzzSelfTest,
  type PccBundle,
  scanDiffAttackSurface,
  scanSatisficingSignals,
  verifyProofCarryingChange,
} from "../../contexts/quality";
import { needList, needNumber, needObject, needText } from "./mcp-args";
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
      const baseMs = needNumber(a, "baselineMs");
      const candMs = needNumber(a, "candidateMs");
      const mismatches = needNumber(a, "mismatchCount");
      const candMem = typeof a.candidateMemoryKb === "number" ? a.candidateMemoryKb : 128;
      const baseMem = typeof a.baselineMemoryKb === "number" ? a.baselineMemoryKb : 128;
      return selectBestEquivalentCandidate(
        [
          {
            id: "candidate-1",
            label: "candidate-1",
            equivalent: mismatches === 0,
            checkedCases: needNumber(a, "checkedCases"),
            latencyMs: candMs,
            memoryKb: candMem,
          },
        ],
        { latencyMs: baseMs, memoryKb: baseMem },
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
      const diff = needText(a, "diff");
      const candidates = scanDiffAttackSurface(diff);
      const hits = new Set<string>(candidates.map((c) => c.category));
      if (/eval\s*\(|new\s+Function\s*\(/.test(diff)) hits.add("dynamic-code-exec");
      if (/dangerously-skip-permissions|bypassPermissions/.test(diff))
        hits.add("permission-bypass");
      if (/GH_TOKEN|GITHUB_TOKEN/.test(diff)) hits.add("token-exposure");
      return { clean: hits.size === 0, findings: [...hits], candidates };
    },
    shipwright_satisfix_audit: (a) => {
      const signals = scanSatisficingSignals(needText(a, "diff"));
      return { clean: signals.length === 0, signals };
    },
    shipwright_fuzz_selftest: (a) => {
      const seed = typeof a.seed === "number" ? a.seed : 42;
      const iterations = typeof a.iterations === "number" ? Math.min(a.iterations, 200) : 40;
      return fuzzSelfTest({ seed, iterations });
    },
    shipwright_pcc_verify: (a) => verifyProofCarryingChange(needObject<PccBundle>(a, "bundle")),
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
      const envKeys = needList<string>(a, "envKeys").map(String);
      const exposedSecrets = detectExposedSecretEnvVars(envKeys);
      return { exposedSecrets, passed: exposedSecrets.length === 0 };
    },
    shipwright_exception_triage: (a) =>
      evaluateReviewByException(needList<string>(a, "paths").map(String)),
  };
}

function buildDeliveryHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_trust_tier: (a) =>
      evaluateTrustTier({
        filesChanged: needList<string>(a, "files").map(String),
        linesChanged: needNumber(a, "linesChanged"),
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
        stage: normalizeCanaryStage(needNumber(a, "stage")),
        errorRatePct: needNumber(a, "errorRatePct"),
        p99LatencyMs: needNumber(a, "p99LatencyMs"),
        sampleCount: needNumber(a, "sampleCount"),
      }),
  };
}

function buildObsAndLearningHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_counterfactual_blame: (a) => {
      const incidentId = typeof a.incidentId === "string" ? a.incidentId : "mcp-inc";
      const spans: readonly CausalSpan[] = needList<CausalSpan>(a, "spans");
      const failedId = spans[spans.length - 1]?.spanId ?? "build";
      return assignCounterfactualCredit(incidentId, spans, failedId);
    },
    shipwright_exp_graph_query: (a) => {
      const changed =
        a.changedFiles && typeof a.changedFiles === "object"
          ? (a.changedFiles as Record<string, string>)
          : {};
      const symbols = Array.isArray(a.symbols) ? a.symbols.map(String) : [];
      const targetFile = needText(a, "targetFile");
      const inv = invalidateStaleExperienceNodes(needList<ExperienceNode>(a, "nodes"), changed);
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
