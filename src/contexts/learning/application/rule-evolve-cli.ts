/**
 * Shipwright v10.0 Pillar 4 (`RuleEvolve` Eval-Ratcheted Self-Evolving Coding Rules):
 * F2 application handler for `shipwright rules evolve (--demo | --pool <pool.json>) [--json]`.
 */
import type { WorkspaceStore } from "../../../shared/kernel/ports";
import {
  decideRulePromotion,
  estimateRuleTokens,
  proposeRuleMutations,
  type RuleFailureSignal,
  type RulePool,
} from "../domain/rule-evolve";

export interface RulesCliIO {
  out(text: string): void;
  err(text: string): void;
}

const DEMO_POOL: RulePool = {
  version: 1,
  maxTokens: 160,
  rules: [
    {
      id: "safety-f9-no-token",
      title: "F9 Zero-Privilege Agents",
      body: "Agents never receive GitHub credentials or elevated permission modes (F9).",
      category: "safety",
      protected: true,
      wins: 18,
      tokens: 20,
    },
    {
      id: "bloated-style-note",
      title: "Verbose style guidance",
      body: "Keep files small and modular. Additionally, avoid writing long repetitive prose paragraphs in coding rule files because every redundant sentence bloats every agent prompt across hundreds of turns.",
      category: "style",
      wins: 3,
      tokens: estimateRuleTokens(
        "Verbose style guidance Keep files small and modular. Additionally, avoid writing long repetitive prose paragraphs in coding rule files because every redundant sentence bloats every agent prompt across hundreds of turns.",
      ),
    },
    {
      id: "stale-unproven-rule",
      title: "Stale heuristic",
      body: "Unverified ad-hoc rule with zero measured eval wins over the last 30 runs.",
      category: "style",
      wins: 0,
      tokens: 35,
    },
  ],
};

const DEMO_SIGNALS: readonly RuleFailureSignal[] = [
  {
    kind: "f10-missing-fence",
    count: 4,
    sample: "Pass FenceToken + IdempotencyKey on every GitHub writer call.",
  },
];

function flagValue(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function loadRuleInputs(
  args: readonly string[],
  ws: WorkspaceStore,
  io: RulesCliIO,
): Promise<{ readonly pool: RulePool; readonly signals: readonly RuleFailureSignal[] } | null> {
  if (args.includes("--demo")) return { pool: DEMO_POOL, signals: DEMO_SIGNALS };
  const poolPath = flagValue(args, "--pool");
  if (!poolPath) {
    io.err(
      "Usage: shipwright rules evolve (--demo | --pool <pool.json>) [--signals <signals.json>] [--ratchet-accept] [--max-tokens N] [--json]\n",
    );
    return null;
  }
  const rawPool = await ws.readText(poolPath);
  if (rawPool === null) {
    io.err(`Rule pool file not found: ${poolPath}\n`);
    return null;
  }
  const pool = JSON.parse(rawPool) as RulePool;
  const sigPath = flagValue(args, "--signals");
  let signals: readonly RuleFailureSignal[] = [];
  if (sigPath) {
    const rawSig = await ws.readText(sigPath);
    if (rawSig !== null) signals = JSON.parse(rawSig) as RuleFailureSignal[];
  }
  return { pool, signals };
}

/** Runs `shipwright rules evolve` and outputs proposal + fail-closed promotion verdict. */
export async function runRulesCommand(
  args: readonly string[],
  ws: WorkspaceStore,
  io: RulesCliIO,
): Promise<number> {
  const sub = args[0];
  if (!sub || sub === "help" || sub === "--help" || sub === "-h") {
    io.out(
      "Usage: shipwright rules evolve (--demo | --pool <pool.json>) [--signals <signals.json>] [--ratchet-accept] [--max-tokens N] [--json]\n",
    );
    return 0;
  }
  if (sub !== "evolve") {
    io.err(`Unknown rules subcommand: ${sub}\n`);
    return 1;
  }
  const loaded = await loadRuleInputs(args.slice(1), ws, io);
  if (!loaded) return 1;
  const maxRaw = flagValue(args, "--max-tokens");
  const maxTokens = maxRaw ? Number.parseInt(maxRaw, 10) : loaded.pool.maxTokens;
  const budget = Number.isFinite(maxTokens) && maxTokens > 0 ? maxTokens : loaded.pool.maxTokens;
  const proposal = proposeRuleMutations(loaded.pool, loaded.signals, budget);
  const ratchetAccept = args.includes("--ratchet-accept");
  const decision = decideRulePromotion(loaded.pool, proposal.candidatePool, ratchetAccept, budget);
  const payload = { schema: 1, proposal, decision };
  io.out(
    args.includes("--json")
      ? `${JSON.stringify(payload, null, 2)}\n`
      : `RuleEvolve v${proposal.candidatePool.version}: ${proposal.mutations.length} mutations (${proposal.totalTokensBefore} -> ${proposal.totalTokensAfter} tokens), promoted=${decision.promoted} — ${decision.reasons[0] ?? ""}\n`,
  );
  return 0;
}
