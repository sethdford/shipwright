/** Pure in-process handlers for the governed Shipwright MCP tools. */
import { evaluateTrustTier } from "../../contexts/delivery";
import type { McpToolHandler } from "../../contexts/integrations";
import {
  type ComplexityTier,
  type ModelProvider,
  type PipelineStage,
  selectBestEquivalentCandidate,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "../../contexts/intelligence";
import {
  type ExperienceNode,
  invalidateStaleExperienceNodes,
  queryPortableExperienceGraph,
} from "../../contexts/learning";
import { verifySpec } from "../../contexts/planning";
import { BOUNDED_CONTEXTS, isBoundedContext, listCapabilities } from "../../contexts/platform";
import { scanDiffAttackSurface, scanLimits } from "../../contexts/quality";
import { isTestFile } from "../../shared/kernel/test-path";
import { needList, needNumber, needText } from "./mcp-args";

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
      return {
        matched: hits.size > 0,
        findings: [...hits],
        candidates,
        limits: scanLimits(diff),
      };
    },
  };
}

function buildDeliveryHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_trust_tier: (a) => {
      const filesChanged = needList<string>(a, "files").map(String);
      const files = filesChanged.filter((f) => !isTestFile(f)).length;
      return evaluateTrustTier({
        filesChanged,
        size: { files, lines: needNumber(a, "linesChanged") },
        signed: Boolean(a.signed ?? false),
      });
    },
  };
}

function buildObsAndLearningHandlers(): Record<string, McpToolHandler> {
  return {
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
    ...buildDeliveryHandlers(),
    ...buildObsAndLearningHandlers(),
  };
}
