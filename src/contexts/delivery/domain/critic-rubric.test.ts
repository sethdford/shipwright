import { describe, expect, test } from "bun:test";
import {
  BUILTIN_ANTI_GAMING_CHECKS,
  renderCriticRubricSection,
  synthesizeCriticRubric,
} from "./critic-rubric";

describe("Run-Ledger -> Probe-Critic Adversarial Rubric (arXiv:2606.10306)", () => {
  test("always includes built-in anti-gaming checks even when ledger is empty", () => {
    const checks = synthesizeCriticRubric([]);
    expect(checks.length).toBe(BUILTIN_ANTI_GAMING_CHECKS.length);
    const md = renderCriticRubricSection(checks);
    expect(md).toContain("No test weakening or skipping");
    expect(md).toContain("anti-gaming-stubs");
  });

  test("ranks historical Run Ledger failures, maps known architecture patterns, and deduplicates", () => {
    const checks = synthesizeCriticRubric([
      { kind: "fence_violation", count: 4, sample: "F10 missing FenceToken on write" },
      { kind: "outcome:failed", count: 3, sample: "circuit_breaker progress stalled" },
      { kind: "fence_violation", count: 1, sample: "F10 duplicate" },
      { kind: "outcome:failed", count: 2, sample: "custom OOM in worker pool" },
    ]);
    const ids = checks.map((c) => c.id);
    expect(ids).toContain("ledger-fence");
    expect(ids).toContain("ledger-stalled");
    expect(ids.filter((id) => id === "ledger-fence").length).toBe(1);
    const md = renderCriticRubricSection(checks);
    expect(md).toContain("seen 4x");
    expect(md).toContain("custom OOM in worker pool");
  });
});
