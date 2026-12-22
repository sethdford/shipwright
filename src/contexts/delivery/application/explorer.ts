import type { FenceToken } from "../../../shared/kernel/durability";
import type { AgentRunner } from "../../../shared/kernel/ports";
import {
  buildExplorerPrompt,
  EXPLORER_TOOLS,
  type ExplorerPacket,
  shouldInvokeCheapExplorer,
} from "../domain/explorer-packet";
import type { LoopExplorerPort, LoopPorts } from "../loop-ports";

const EXPLORER_MODEL = "haiku";
const EXPLORER_MAX_TURNS = 4;
const EXPLORER_MAX_BUDGET_USD = 0.25;
const EXPLORER_TIMEOUT_MS = 90_000;

export interface RunExplorerInput {
  readonly repoRoot: string;
  readonly query: string;
  readonly explorer?: LoopExplorerPort;
  readonly agent?: AgentRunner;
  readonly allowLlmFallback?: boolean;
  readonly baseRef?: string;
}

async function runCheapExplorerLlm(
  input: RunExplorerInput,
  ast: {
    readonly candidateFiles: readonly string[];
    readonly relatedTests: readonly string[];
    readonly briefText: string;
  },
): Promise<ExplorerPacket> {
  const agent = input.agent;
  if (!agent) return { ...ast, explorerCostUsd: 0, source: "ast-only" };
  const task = await agent.runTask({
    prompt: buildExplorerPrompt(ast.candidateFiles),
    data: input.query,
    cwd: input.repoRoot,
    memoryRef: input.baseRef || undefined,
    model: EXPLORER_MODEL,
    effort: "low",
    allowedTools: EXPLORER_TOOLS,
    maxTurns: EXPLORER_MAX_TURNS,
    maxBudgetUsd: EXPLORER_MAX_BUDGET_USD,
    timeoutMs: EXPLORER_TIMEOUT_MS,
  });
  if (!task.ok) {
    return { ...ast, explorerCostUsd: task.error.usage.costUsd, source: "ast-only" };
  }
  return {
    ...ast,
    explorerNotes: task.value.summary.trim(),
    explorerCostUsd: task.value.usage.costUsd,
    source: "ast+llm",
  };
}

/**
 * Two-tier Cheap AST Explorer (arXiv:2608.29675):
 * 1. Runs zero-LLM deterministic AST/import/test localization first.
 * 2. Only invokes a cheap read-only `haiku` explorer when AST yields < 2 candidate files.
 */
export async function localizeForTask(input: RunExplorerInput): Promise<ExplorerPacket> {
  const ast = input.explorer
    ? await input.explorer.localizeRepo(input.repoRoot, input.query)
    : { candidateFiles: [], relatedTests: [], briefText: "" };
  if (!input.allowLlmFallback || !input.agent || !shouldInvokeCheapExplorer(ast.candidateFiles)) {
    return { ...ast, explorerCostUsd: 0, source: "ast-only" };
  }
  return runCheapExplorerLlm(input, ast);
}

/** Runs localization for a durable build loop and journals `loop.explorer` under `fence`. */
export async function runLoopExplorer(
  repoRoot: string,
  goal: string,
  baseRef: string,
  fence: FenceToken,
  ports: LoopPorts,
  allowLlmFallback = false,
): Promise<ExplorerPacket> {
  const packet = await localizeForTask({
    repoRoot,
    query: goal,
    explorer: ports.explorer,
    agent: ports.agent,
    allowLlmFallback: allowLlmFallback && Boolean(ports.explorer),
    baseRef,
  });
  await ports.durability.journal.append(fence, {
    type: "loop.explorer",
    at: new Date(ports.now()).toISOString(),
    data: {
      source: packet.source,
      candidateCount: packet.candidateFiles.length,
      testCount: packet.relatedTests.length,
      costUsd: packet.explorerCostUsd,
    },
  });
  return packet;
}

/** Cheap read-only localization helper for `runPlan` when AST brief yielded no files. */
export async function explorePlanHint(
  repoRoot: string,
  query: string,
  grounding: string,
  agent: AgentRunner,
  baseRef: string,
  enabled: boolean,
): Promise<{ readonly note: string; readonly costUsd: number }> {
  const hasAstLocalization =
    grounding.includes("## Repository model") && !grounding.includes("(nothing matched");
  if (!enabled || hasAstLocalization) return { note: "", costUsd: 0 };
  const pkt = await localizeForTask({
    repoRoot,
    query,
    agent,
    allowLlmFallback: true,
    baseRef,
  });
  return { note: pkt.explorerNotes ?? "", costUsd: pkt.explorerCostUsd };
}
