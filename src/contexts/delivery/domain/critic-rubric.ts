/**
 * Pure F1 Run-Ledger -> Probe-Critic Adversarial Rubric synthesizer
 * (arXiv:2606.10306; arXiv:2604.14242).
 *
 * Translates recurring historical failure signatures recorded in the durable Run Ledger into
 * targeted adversarial checks injected into the Probe-and-Resume Execution Critic, combined with
 * always-on anti-gaming invariants.
 */

export interface HistoricalFailureSignal {
  readonly kind: string;
  readonly count: number;
  readonly sample: string;
}

export interface CriticRubricCheck {
  readonly id: string;
  readonly title: string;
  readonly check: string;
  readonly frequency: number;
}

export const BUILTIN_ANTI_GAMING_CHECKS: readonly CriticRubricCheck[] = [
  {
    id: "anti-gaming-tests",
    title: "No test weakening or skipping",
    check:
      "Confirm diff against S0 adds no `.skip`, `.only`, weakened assertions, or deleted regression tests.",
    frequency: 0,
  },
  {
    id: "anti-gaming-stubs",
    title: "No hardcoded test-input shortcuts or silent error swallowing",
    check:
      "Verify production code handles general inputs (not test-fixture constants) and propagates errors fail-closed.",
    frequency: 0,
  },
];

interface PatternTemplate {
  readonly id: string;
  readonly re: RegExp;
  readonly title: string;
  readonly check: string;
}

const KNOWN_PATTERNS: readonly PatternTemplate[] = [
  {
    id: "ledger-fence",
    re: /fence|idempotency|f10/i,
    title: "Fenced durability & F10 write safety",
    check:
      "Verify every GitHub/durability write requires a FenceToken + IdempotencyKey and stays inside audited adapters.",
  },
  {
    id: "ledger-size-f7",
    re: /f7|size-ratchet|300 lines|40 lines/i,
    title: "F7 file & function size limits",
    check: "Confirm modified TS files stay <= 300 lines and functions stay <= 40 lines.",
  },
  {
    id: "ledger-isolation-f8",
    re: /f8|real home|test-isolation|process\.env/i,
    title: "F8 test environment isolation",
    check:
      "Verify new/edited tests use createTestEnv() and never touch real HOME, ~/.shipwright, or shared tmux.",
  },
  {
    id: "ledger-privilege-f9",
    re: /f9|gh_token|github_token|bypass|privilege/i,
    title: "F9 agent privilege scrubbing",
    check: "Ensure no GitHub tokens or permission-bypass flags can reach agent subprocesses.",
  },
  {
    id: "ledger-stalled",
    re: /stalled|zero.?diff|circuit_breaker|timeout/i,
    title: "Progress & timeout resilience",
    check:
      "Verify candidate actually mutates target code with non-empty diff and avoids unbounded waits or silent loops.",
  },
  {
    id: "ledger-parity",
    re: /parity|regression|test_fail|test.?gate/i,
    title: "Regression & CLI parity preservation",
    check:
      "Run affected unit/parity checks inside the fork to confirm existing CLI flags, output wording, and exit codes remain intact.",
  },
];

function signalToCheck(sig: HistoricalFailureSignal, idx: number): CriticRubricCheck {
  const haystack = `${sig.kind} ${sig.sample}`;
  for (const tpl of KNOWN_PATTERNS) {
    if (tpl.re.test(haystack)) {
      return {
        id: tpl.id,
        title: tpl.title,
        check: `${tpl.check} (seen ${sig.count}x in recent ledger runs)`,
        frequency: sig.count,
      };
    }
  }
  const cleanSample = sig.sample.replace(/\s+/g, " ").trim().slice(0, 120);
  return {
    id: `ledger-custom-${idx + 1}`,
    title: `Recurring failure: ${sig.kind}`,
    check: `Probe specifically for regression matching historical failure "${cleanSample || sig.kind}" (seen ${sig.count}x).`,
    frequency: sig.count,
  };
}

/** Synthesizes deduplicated adversarial rubric checks from Run Ledger failure signals + anti-gaming defaults. */
export function synthesizeCriticRubric(
  signals: readonly HistoricalFailureSignal[],
  maxLearned = 5,
): readonly CriticRubricCheck[] {
  const ranked = [...signals].filter((s) => s.count > 0).sort((a, b) => b.count - a.count);
  const byId = new Map<string, CriticRubricCheck>();
  for (let i = 0; i < ranked.length && byId.size < maxLearned; i++) {
    const sig = ranked[i];
    if (!sig) continue;
    const mapped = signalToCheck(sig, i);
    const prev = byId.get(mapped.id);
    if (!prev || mapped.frequency > prev.frequency) byId.set(mapped.id, mapped);
  }
  return [...BUILTIN_ANTI_GAMING_CHECKS, ...byId.values()];
}

/** Renders the synthesized adversarial rubric for injection into `buildProbeCriticPrompt`. */
export function renderCriticRubricSection(checks: readonly CriticRubricCheck[]): string {
  if (checks.length === 0) return "";
  const lines = ["## Repo-Specific Adversarial Rubric (Anti-Gaming + Run Ledger)"];
  for (const c of checks) {
    lines.push(`- **${c.title}** (\`${c.id}\`): ${c.check}`);
  }
  return lines.join("\n");
}
