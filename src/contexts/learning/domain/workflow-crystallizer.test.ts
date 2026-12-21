import { describe, expect, test } from "bun:test";
import {
  compilePlaybookToTypeScript,
  crystallizePlaybooks,
  evaluatePlaybookDrift,
  type RecordedTrajectory,
} from "./workflow-crystallizer";

describe("Neuro-Symbolic Workflow Crystallizer & Drift Gate (arXiv:2610.33876 + arXiv:2612.23805)", () => {
  test("crystallizes high-support reliable trajectories and rejects flaky or low-support ones", () => {
    const steps = [
      { tool: "bun", argPattern: "run format", exitCode: 0 },
      { tool: "bun", argPattern: "run lint", exitCode: 0 },
      { tool: "bun", argPattern: "run typecheck", exitCode: 0 },
    ];
    const trajectories: RecordedTrajectory[] = [
      { runId: "r1", taskKind: "lint-fix", succeeded: true, costUsd: 0.42, steps },
      { runId: "r2", taskKind: "lint-fix", succeeded: true, costUsd: 0.38, steps },
      { runId: "r3", taskKind: "lint-fix", succeeded: true, costUsd: 0.4, steps },
      // Flaky sequence (50% success) must NOT crystallize
      { runId: "f1", taskKind: "flaky-refactor", succeeded: true, costUsd: 1.2, steps },
      { runId: "f2", taskKind: "flaky-refactor", succeeded: false, costUsd: 1.5, steps },
      { runId: "f3", taskKind: "flaky-refactor", succeeded: true, costUsd: 1.1, steps },
      { runId: "f4", taskKind: "flaky-refactor", succeeded: false, costUsd: 1.4, steps },
    ];

    const playbooks = crystallizePlaybooks(trajectories, 3, 0.9);
    expect(playbooks).toHaveLength(1);
    const pb = playbooks[0];
    expect(pb?.taskKind).toBe("lint-fix");
    expect(pb?.supportCount).toBe(3);
    expect(pb?.successRate).toBe(1);
    expect(pb?.estimatedSavedUsdPerRun).toBeCloseTo(0.4, 2);

    if (pb) {
      const ts = compilePlaybookToTypeScript(pb);
      expect(ts).toContain("export const PLAYBOOK");
      expect(ts).toContain('"lint-fix"');
    }
  });

  test("Advise-Execute-Verify drift gate executes at 0 tokens when clean and falls back to LLM on drift", () => {
    const [pb] = crystallizePlaybooks(
      [1, 2, 3].map((i) => ({
        runId: `r${i}`,
        taskKind: "dep-bump",
        succeeded: true,
        costUsd: 0.6,
        steps: [{ tool: "bun", argPattern: "update && bun run check", exitCode: 0 }],
      })),
    );
    if (!pb) throw new Error("expected playbook");

    const go = evaluatePlaybookDrift(pb, {
      taskKind: "dep-bump",
      satisfiedPreconditions: ["clean_worktree", "task_kind:dep-bump", "gates_green"],
      recentFailureStreak: 0,
    });
    expect(go.action).toBe("execute_playbook");
    expect(go.driftDetected).toBe(false);

    const driftedStreak = evaluatePlaybookDrift(pb, {
      taskKind: "dep-bump",
      satisfiedPreconditions: ["clean_worktree", "task_kind:dep-bump", "gates_green"],
      recentFailureStreak: 1,
    });
    expect(driftedStreak.action).toBe("fallback_to_llm");
    expect(driftedStreak.driftDetected).toBe(true);

    const driftedPre = evaluatePlaybookDrift(pb, {
      taskKind: "dep-bump",
      satisfiedPreconditions: ["clean_worktree"],
      recentFailureStreak: 0,
    });
    expect(driftedPre.action).toBe("fallback_to_llm");
    expect(driftedPre.reason).toContain("Unsatisfied preconditions");
  });
});
