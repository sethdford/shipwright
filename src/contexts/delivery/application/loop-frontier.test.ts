import { describe, expect, test } from "bun:test";
import type { AgentRunner, TaskSpec } from "../../../shared/kernel/ports";
import { ok } from "../../../shared/kernel/result";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { parseLoopArgs } from "../domain/loop-args";
import type { LoopPorts } from "../loop-ports";
import { runLoop } from "./loop";

function makeFrontierHarness(opts: {
  readonly onTask: (
    spec: TaskSpec,
    callNum: number,
  ) => {
    readonly summary: string;
    readonly sessionId?: string;
    readonly costUsd?: number;
  };
  readonly candidateFiles?: readonly string[];
  readonly insertionsByCall?: readonly number[];
  readonly fileHashesByCall?: readonly Record<string, string>[];
}): {
  readonly ports: LoopPorts;
  readonly seenSpecs: TaskSpec[];
  readonly forkCalls: number[];
} {
  const seenSpecs: TaskSpec[] = [];
  const forkCalls: number[] = [];
  let calls = 0;
  let diffIdx = 0;
  let hashIdx = 0;
  const durability = createInMemoryDurability(() => Date.now());
  const agent: AgentRunner = {
    decide: async () => {
      throw new Error("unused");
    },
    runTask: async (spec) => {
      seenSpecs.push(spec);
      calls += 1;
      const out = opts.onTask(spec, calls);
      return ok({
        summary: out.summary,
        usage: {
          costUsd: out.costUsd ?? 0.05,
          inputTokens: 100,
          outputTokens: 50,
          durationMs: 10,
        },
        turns: 1,
        sessionId: out.sessionId ?? `sess-${calls}`,
      });
    },
  };
  const ports: LoopPorts = {
    durability,
    agent,
    commands: {
      run: async () => ok({ passed: true, exitCode: 0, timedOut: false, tail: "all tests passed" }),
    },
    git: {
      isGitRepo: async () => true,
      repoRoot: async () => ok("/fake/repo"),
      headSha: async () => ok("base-sha-000"),
      diffStatInsertions: async () => opts.insertionsByCall?.[diffIdx++] ?? 25,
      diffText: async () => "+export const ok = true;\n",
      diffHash: async () => `hash-${diffIdx}`,
      statusShort: async () => " M src/app.ts",
      recentLog: async () => "abc1234 initial",
      commitCount: async () => 1,
      autoCommit: async () => ok(true),
      changedFileHashes: async () => opts.fileHashesByCall?.[hashIdx++] ?? {},
    },
    artifacts: {
      read: async () => ok(""),
      write: async () => ok(undefined),
      exists: async () => false,
      remove: async () => ok(undefined),
      list: async () => ok([]),
    },
    files: { readText: async () => ok("") },
    costs: { record: async () => {} },
    budget: {
      checkDailyBudget: async () => ok({ exhausted: false, spentUsd: 1.0, limitUsd: 25.0 }),
    },
    probeFork: {
      withCandidateFork: async (_repo, _base, fn) => {
        forkCalls.push(1);
        return ok(await fn("/tmp/fake-probe-fork"));
      },
    },
    explorer: {
      localizeRepo: async () => ({
        candidateFiles: opts.candidateFiles ?? ["src/app.ts", "src/util.ts"],
        relatedTests: ["src/app.test.ts"],
        briefText: "Files: src/app.ts, src/util.ts",
      }),
    },
    criticRubric: {
      loadRecentFailures: async () => [
        { kind: "fence_violation:F10", count: 3, sample: "F10 missing FenceToken on write" },
      ],
    },
    now: () => Date.parse("2026-12-21T12:00:00Z"),
    sleep: async () => {},
    cwd: () => "/fake/repo",
    checkClaudeAvailable: async () => true,
  };
  return { ports, seenSpecs, forkCalls };
}

describe("Live Loop Moves 1-4: Probe-and-Resume + Cheap AST Explorer + BATS + Context Folding + Ledger Rubric", () => {
  test("Probe-and-Resume injects Run-Ledger rubric, rejects first LOOP_COMPLETE, resumes builder with folded working memory, and approves round 2", async () => {
    const h = makeFrontierHarness({
      onTask: (spec, n) => {
        if (spec.cwd === "/tmp/fake-probe-fork") {
          return n === 2
            ? {
                summary:
                  'PROBE_VERDICT_JSON: {"approved":false,"summary":"Empty input crashes","checksRun":["bun test"],"challengerFindings":["empty string unhandled"],"defects":[{"severity":"blocker","location":"src/app.ts:9","evidence":"throws TypeError","reproCommand":"bun test src/app.test.ts"}]}',
              }
            : {
                summary:
                  'PROBE_VERDICT_JSON: {"approved":true,"summary":"All edge probes pass","checksRun":["bun test"],"challengerFindings":[],"defects":[]}',
              };
        }
        return { summary: "Implemented and tested. LOOP_COMPLETE", sessionId: "builder-sess-42" };
      },
    });
    const parsed = parseLoopArgs(
      ["Fix edge case", "--test-cmd", "bun test", "--audit-agent", "--max-iterations", "5"],
      {},
    );
    if (!parsed.ok || parsed.value.kind !== "run") throw new Error("parse failed");
    const lines: string[] = [];
    const res = await runLoop(parsed.value.options, h.ports, (l) => lines.push(l));

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.status).toBe("complete");
    expect(res.value.iterations).toBe(2);
    expect(h.forkCalls).toHaveLength(2);
    // Call 1: Builder iter 1 (gets BATS + AST ExplorerPacket, no folded memory yet)
    expect(h.seenSpecs[0]?.prompt).toContain("## Budget & Execution Status (BATS)");
    expect(h.seenSpecs[0]?.prompt).toContain("## Repository Localization Packet");
    expect(h.seenSpecs[0]?.prompt).not.toContain("## Working Memory (Trajectory-Folded)");
    expect(h.seenSpecs[0]?.resumeSessionId).toBeUndefined();
    // Call 2: Probe critic in disposable fork receives anti-gaming + Run-Ledger adversarial rubric
    expect(h.seenSpecs[1]?.cwd).toBe("/tmp/fake-probe-fork");
    expect(h.seenSpecs[1]?.memoryRef).toBe("base-sha-000");
    expect(h.seenSpecs[1]?.prompt).toContain("## Repo-Specific Adversarial Rubric");
    expect(h.seenSpecs[1]?.prompt).toContain("ledger-fence");
    // Call 3: Builder iter 2 RESUMES exact session with folded working memory + critic defects
    expect(h.seenSpecs[2]?.resumeSessionId).toBe("builder-sess-42");
    expect(h.seenSpecs[2]?.prompt).toContain("## Working Memory (Trajectory-Folded)");
    expect(h.seenSpecs[2]?.prompt).toContain("src/app.ts:9: throws TypeError");
    expect(h.seenSpecs[2]?.prompt).toContain("[BLOCKER] src/app.ts:9: throws TypeError");
    expect(h.seenSpecs[2]?.prompt).toContain("bun test src/app.test.ts");
  });

  test("invokes cheap haiku read-only explorer when AST finds < 2 files and injects zero-diff diagnostic nudge", async () => {
    const h = makeFrontierHarness({
      candidateFiles: [],
      insertionsByCall: [0, 30],
      onTask: (spec, n) => {
        if (spec.model === "haiku") {
          return {
            summary: "Primary file: src/target.ts\nTests: src/target.test.ts",
            costUsd: 0.02,
          };
        }
        if (spec.cwd === "/tmp/fake-probe-fork") {
          return {
            summary:
              'PROBE_VERDICT_JSON: {"approved":true,"summary":"Verified","checksRun":["bun test"],"challengerFindings":[],"defects":[]}',
          };
        }
        return n === 2
          ? { summary: "I inspected the code without editing.", sessionId: "b-1" }
          : { summary: "Applied fix. LOOP_COMPLETE", sessionId: "b-1" };
      },
    });
    const parsed = parseLoopArgs(
      ["Fix target", "--test-cmd", "bun test", "--audit-agent", "--max-iterations", "4"],
      {},
    );
    if (!parsed.ok || parsed.value.kind !== "run") throw new Error("parse failed");
    const res = await runLoop(parsed.value.options, h.ports, () => {});
    expect(res.ok).toBe(true);
    // Call 1: Cheap haiku explorer (read-only)
    expect(h.seenSpecs[0]?.model).toBe("haiku");
    expect(h.seenSpecs[0]?.effort).toBe("low");
    expect(h.seenSpecs[0]?.allowedTools).toEqual(["Read", "Glob", "Grep"]);
    // Call 2: Builder iter 1 receives explorer notes
    expect(h.seenSpecs[1]?.prompt).toContain("Primary file: src/target.ts");
    // Call 3: Builder iter 2 receives explicit zero-diff diagnostic nudge
    expect(h.seenSpecs[2]?.prompt).toContain("+0 diff insertions");
  });

  test("MemTrace reconciles live file hashes across iterations and evicts stale pre-edit traces", async () => {
    const h = makeFrontierHarness({
      fileHashesByCall: [
        { "src/app.ts": "hash-v1" },
        { "src/app.ts": "hash-v2" },
        { "src/app.ts": "hash-v2" },
      ],
      onTask: (_spec, n) => {
        if (n === 1) return { summary: "Observed old buggy parser in src/app.ts" };
        if (n === 2) return { summary: "Rewrote parser in src/app.ts" };
        return { summary: "Verified final tests. LOOP_COMPLETE" };
      },
    });
    const parsed = parseLoopArgs(
      ["Fix parser", "--test-cmd", "bun test", "--max-iterations", "4"],
      {},
    );
    if (!parsed.ok || parsed.value.kind !== "run") throw new Error("parse failed");
    const res = await runLoop(parsed.value.options, h.ports, () => {});
    expect(res.ok).toBe(true);
    // Iter 2 receives valid iter-1 trace anchored at hash-v1
    expect(h.seenSpecs[1]?.prompt).toContain("src/app.ts@hash-v1");
    // Iter 3 sees iter-1 trace evicted after src/app.ts changed to hash-v2
    expect(h.seenSpecs[2]?.prompt).toContain("Stale traces evicted");
    expect(h.seenSpecs[2]?.prompt).toContain("invalidated at iter 2 by `src/app.ts`");
  });
});
