import { describe, expect, test } from "bun:test";
import { type EffectProgram, perform, replayEffectTrace, runEffectProgram } from "./effect-kernel";

describe("Algebraic Effect-Typed Capability Kernel & Time-Travel Replay (ADR-0037)", () => {
  const sampleProgram: EffectProgram<"read_repo" | "solve_z3" | "fenced_gh_write", string> =
    function* () {
      const spec = (yield perform("read_repo", { path: "docs/spec.md" })) as string | null;
      const verdict = (yield perform("solve_z3", {
        smt2: `(assert (= x ${spec?.length ?? 0}))`,
      })) as "sat" | "unsat" | "unknown";
      if (verdict !== "unsat") return "blocked";
      const res = (yield perform("fenced_gh_write", {
        fenceEpoch: 7,
        idempotencyKey: "pr-9100",
        action: "approve",
      })) as { applied: boolean; ref?: string };
      return res.applied ? `merged:${res.ref}` : "skipped";
    };

  test("executes typed effects, records trace, and replays 100% offline with identical result", async () => {
    const live = await runEffectProgram(sampleProgram, {
      read_repo: () => "REQ-001",
      solve_z3: () => "unsat",
      fenced_gh_write: () => ({ applied: true, ref: "sha-abc" }),
    });
    expect(live.value).toBe("merged:sha-abc");
    expect(live.trace).toHaveLength(3);

    const replayed = replayEffectTrace(sampleProgram, live.trace);
    expect(replayed.deterministic).toBe(true);
    expect(replayed.stepsReplayed).toBe(3);
    expect(replayed.value).toBe("merged:sha-abc");
  });

  test("replayEffectTrace detects behavioral divergence when payload or effect order changes", async () => {
    const live = await runEffectProgram(sampleProgram, {
      read_repo: () => "REQ-001",
      solve_z3: () => "unsat",
      fenced_gh_write: () => ({ applied: true, ref: "sha-abc" }),
    });
    const mutated: EffectProgram<"read_repo" | "solve_z3", string> = function* () {
      yield perform("read_repo", { path: "docs/DIFFERENT.md" });
      return "done";
    };
    const replayed = replayEffectTrace(mutated, live.trace);
    expect(replayed.deterministic).toBe(false);
    expect(replayed.divergence).toContain("Step 0");
  });
});
