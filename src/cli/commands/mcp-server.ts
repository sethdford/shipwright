/** Thin CLI command for `shipwright mcp-server` (governed MCP JSON-RPC 2.0 server). */
import { evaluateTrustTier } from "../../contexts/delivery";
import {
  handleShipwrightMcpRequest,
  type McpToolHandler,
  SHIPWRIGHT_MCP_TOOLS,
} from "../../contexts/integrations";
import {
  type ComplexityTier,
  type ModelProvider,
  type PipelineStage,
  selectCrossFamilyReviewer,
  selectModelForStage,
} from "../../contexts/intelligence";
import { verifySpec } from "../../contexts/planning";
import type { Command } from "../command";

function buildDefaultHandlers(): Record<string, McpToolHandler> {
  return {
    shipwright_model_route: (a) => {
      const stage = (typeof a.stage === "string" ? a.stage : "build") as PipelineStage;
      const tier = (typeof a.tier === "string" ? a.tier : "M") as ComplexityTier;
      const providers = Array.isArray(a.providers)
        ? (a.providers.map(String) as ModelProvider[])
        : (["anthropic", "openai", "google"] as ModelProvider[]);
      return selectModelForStage(stage, tier, providers);
    },
    shipwright_cross_family_review_plan: (a) => {
      const author = (
        typeof a.authorProvider === "string" ? a.authorProvider : "anthropic"
      ) as ModelProvider;
      const providers = Array.isArray(a.providers)
        ? (a.providers.map(String) as ModelProvider[])
        : (["anthropic", "openai", "google"] as ModelProvider[]);
      return selectCrossFamilyReviewer(author, providers);
    },
    shipwright_spec_check: (a) => verifySpec(typeof a.text === "string" ? a.text : ""),
    shipwright_trust_tier: (a) => {
      const filesChanged = Array.isArray(a.files) ? a.files.map(String) : [];
      const linesChanged = typeof a.linesChanged === "number" ? a.linesChanged : 20;
      return evaluateTrustTier({ filesChanged, linesChanged, signed: Boolean(a.signed ?? false) });
    },
    shipwright_redteam_scan: (a) => {
      const diff = typeof a.diff === "string" ? a.diff : "";
      const hits: string[] = [];
      if (/eval\s*\(|new\s+Function\s*\(/.test(diff)) hits.push("dynamic-code-exec");
      if (/dangerously-skip-permissions|bypassPermissions/.test(diff))
        hits.push("permission-bypass");
      if (/GH_TOKEN|GITHUB_TOKEN/.test(diff)) hits.push("token-exposure");
      return { clean: hits.length === 0, findings: hits };
    },
  };
}

async function serveStdio(
  handlers: Record<string, McpToolHandler>,
  stdio: { lines(): AsyncIterable<string>; write(line: string): void },
): Promise<number> {
  for await (const raw of stdio.lines()) {
    const line = raw.trim();
    if (!line) continue;
    let req: unknown;
    try {
      req = JSON.parse(line);
    } catch {
      stdio.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      continue;
    }
    const res = await handleShipwrightMcpRequest(req, handlers);
    stdio.write(JSON.stringify(res));
  }
  return 0;
}

export const mcpServerCommand: Command = {
  name: "mcp-server",
  aliases: [],
  summary: "Expose Shipwright frontier verification and routing tools over MCP (JSON-RPC 2.0)",
  usage: "shipwright mcp-server [--list] [--describe] [--once '<json-rpc>']",
  async run(args, ctx) {
    if (args.includes("--list")) {
      ctx.io.out(`${JSON.stringify({ tools: SHIPWRIGHT_MCP_TOOLS }, null, 2)}\n`);
      return 0;
    }
    if (args.includes("--describe")) {
      ctx.io.out(
        `${JSON.stringify({ ready: true, protocol: "mcp-2025-03-26", tools: SHIPWRIGHT_MCP_TOOLS.map((t) => t.name) })}\n`,
      );
      return 0;
    }
    const handlers = buildDefaultHandlers();
    const onceIdx = args.indexOf("--once");
    if (onceIdx >= 0 && onceIdx + 1 < args.length) {
      let req: unknown;
      try {
        req = JSON.parse(args[onceIdx + 1] ?? "");
      } catch {
        ctx.io.err("Invalid JSON passed to --once\n");
        return 2;
      }
      const res = await handleShipwrightMcpRequest(req, handlers);
      ctx.io.out(`${JSON.stringify(res)}\n`);
      return res.error ? 1 : 0;
    }
    return serveStdio(handlers, ctx.stdio());
  },
};
