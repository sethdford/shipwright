/**
 * Pure F1 RuleEvolve — Eval-Ratcheted Self-Evolving Coding Rules (arXiv:2610.00650, NeurIPS 2026).
 *
 * Treats repo coding rules (`CLAUDE.md` / `AGENTS.md` / `.claude/rules/*`) as an evolvable rule
 * pool optimized via deterministic add/compress/prune mutations and gated fail-closed by a paired
 * holdout `eval ratchet` decision, strict token budget, and immutable safety-rule preservation.
 */

export type RuleCategory = "safety" | "architecture" | "testing" | "style";

export interface CodingRule {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly category: RuleCategory;
  readonly protected?: boolean;
  readonly wins?: number;
  readonly tokens: number;
}

export interface RulePool {
  readonly version: number;
  readonly maxTokens: number;
  readonly rules: readonly CodingRule[];
}

export interface RuleFailureSignal {
  readonly kind: string;
  readonly count: number;
  readonly sample: string;
}

export interface RuleMutation {
  readonly op: "add" | "compress" | "prune";
  readonly ruleId: string;
  readonly reason: string;
  readonly beforeTokens: number;
  readonly afterTokens: number;
  readonly rule?: CodingRule;
}

export interface RuleEvolutionProposal {
  readonly candidatePool: RulePool;
  readonly mutations: readonly RuleMutation[];
  readonly totalTokensBefore: number;
  readonly totalTokensAfter: number;
}

export interface RulePromotionDecision {
  readonly promoted: boolean;
  readonly reasons: readonly string[];
  readonly tokenDelta: number;
  readonly activeRuleCount: number;
}

const MAX_COMPRESSED_CHARS = 140;
const MIN_RECURRING_COUNT = 2;

export function estimateRuleTokens(text: string): number {
  return Math.max(1, Math.ceil(text.trim().length / 4));
}

export function poolTokenCount(pool: RulePool): number {
  return pool.rules.reduce((sum, r) => sum + r.tokens, 0);
}

function slugifyKind(kind: string): string {
  return kind
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

function compressBody(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const firstSentence = flat.split(/(?<=[.!?])\s+/)[0] ?? flat;
  const trimmed =
    firstSentence.length <= MAX_COMPRESSED_CHARS
      ? firstSentence
      : `${firstSentence.slice(0, MAX_COMPRESSED_CHARS - 1)}…`;
  return trimmed;
}

function addFailureRules(
  rules: CodingRule[],
  signals: readonly RuleFailureSignal[],
  mutations: RuleMutation[],
): void {
  const sorted = [...signals]
    .filter((s) => s.count >= MIN_RECURRING_COUNT)
    .sort((a, b) => b.count - a.count);
  for (const sig of sorted.slice(0, 3)) {
    const id = `auto-${slugifyKind(sig.kind)}`;
    if (rules.some((r) => r.id === id)) continue;
    const body = `Prevent recurring failure "${sig.kind}" (seen ${sig.count}x): ${compressBody(sig.sample)}`;
    const tokens = estimateRuleTokens(`${sig.kind} ${body}`);
    const rule: CodingRule = {
      id,
      title: `Guard against ${sig.kind}`,
      body,
      category: /fence|cred|bypass|taint|safety/i.test(sig.kind) ? "safety" : "testing",
      wins: sig.count,
      tokens,
    };
    rules.push(rule);
    mutations.push({
      op: "add",
      ruleId: id,
      reason: `Recurring ledger failure (${sig.count}x)`,
      beforeTokens: 0,
      afterTokens: tokens,
      rule,
    });
  }
}

function compressBloatedRules(rules: CodingRule[], mutations: RuleMutation[]): void {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!rule || rule.protected || rule.body.length <= MAX_COMPRESSED_CHARS) continue;
    const nextBody = compressBody(rule.body);
    const nextTokens = estimateRuleTokens(`${rule.title} ${nextBody}`);
    if (nextTokens >= rule.tokens) continue;
    const updated: CodingRule = { ...rule, body: nextBody, tokens: nextTokens };
    rules[i] = updated;
    mutations.push({
      op: "compress",
      ruleId: rule.id,
      reason: `Compressed bloated rule (${rule.tokens} -> ${nextTokens} tokens)`,
      beforeTokens: rule.tokens,
      afterTokens: nextTokens,
      rule: updated,
    });
  }
}

function pruneOverBudget(rules: CodingRule[], maxTokens: number, mutations: RuleMutation[]): void {
  const total = () => rules.reduce((s, r) => s + r.tokens, 0);
  while (total() > maxTokens) {
    const candidates = rules
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => !r.protected)
      .sort((a, b) => (a.r.wins ?? 0) - (b.r.wins ?? 0) || b.r.tokens - a.r.tokens);
    const victim = candidates[0];
    if (!victim) break;
    rules.splice(victim.idx, 1);
    mutations.push({
      op: "prune",
      ruleId: victim.r.id,
      reason: `Pruned lowest-value rule (wins=${victim.r.wins ?? 0}) to fit ${maxTokens}-token budget`,
      beforeTokens: victim.r.tokens,
      afterTokens: 0,
    });
  }
}

/** Proposes deterministic add/compress/prune rule-pool mutations from recurring failure signals. */
export function proposeRuleMutations(
  pool: RulePool,
  failureSignals: readonly RuleFailureSignal[],
  maxTokens: number = pool.maxTokens,
): RuleEvolutionProposal {
  const before = poolTokenCount(pool);
  const nextRules: CodingRule[] = pool.rules.map((r) => ({ ...r }));
  const mutations: RuleMutation[] = [];

  addFailureRules(nextRules, failureSignals, mutations);
  compressBloatedRules(nextRules, mutations);
  pruneOverBudget(nextRules, maxTokens, mutations);

  const candidatePool: RulePool = {
    version: pool.version + 1,
    maxTokens,
    rules: nextRules,
  };
  return {
    candidatePool,
    mutations,
    totalTokensBefore: before,
    totalTokensAfter: poolTokenCount(candidatePool),
  };
}

/**
 * Fail-closed promotion gate for an evolved coding rule pool.
 * Requires paired `eval ratchet` acceptance, token budget compliance, and zero deleted protected rules.
 */
export function decideRulePromotion(
  incumbent: RulePool,
  candidate: RulePool,
  ratchetAccept: boolean,
  maxTokenBudget: number = incumbent.maxTokens,
): RulePromotionDecision {
  const reasons: string[] = [];
  const before = poolTokenCount(incumbent);
  const after = poolTokenCount(candidate);
  if (!ratchetAccept) {
    reasons.push("Rejected: paired holdout eval ratchet did not accept candidate rule pool");
  }
  if (candidate.rules.length === 0) {
    reasons.push("Rejected: candidate rule pool is empty");
  }
  if (after > maxTokenBudget) {
    reasons.push(`Rejected: candidate uses ${after} tokens (budget ${maxTokenBudget})`);
  }
  const candIds = new Set(candidate.rules.map((r) => r.id));
  for (const r of incumbent.rules) {
    if (r.protected && !candIds.has(r.id)) {
      reasons.push(`Rejected: protected safety rule "${r.id}" was removed`);
    }
  }
  if (reasons.length === 0) {
    reasons.push(
      `Promoted rule pool v${candidate.version}: ratchet accepted, ${after}/${maxTokenBudget} tokens, all protected rules preserved`,
    );
  }
  return {
    promoted: reasons.every((r) => r.startsWith("Promoted")),
    reasons,
    tokenDelta: after - before,
    activeRuleCount: candidate.rules.length,
  };
}
