import { describe, expect, test } from "bun:test";
import { parseLoopArgs, renderLoopHelp } from "./loop-args";
import {
  computeVelocityAvg,
  detectStuckness,
  evaluateMaxIterations,
  extractClaudeOutput,
  type LoopRunState,
} from "./loop-convergence";
import { hasCompletionSignal } from "./loop-markers";
import {
  buildLoopPrompt,
  detectSecretLeak,
  evaluateTestGateDiff,
  parseLoopStateMarkdown,
  renderLoopStateMarkdown,
} from "./loop-state";

function makeState(overrides: Partial<LoopRunState> = {}): LoopRunState {
  return {
    runId: "loop-1",
    goal: "Fix auth bug",
    iteration: 1,
    maxIterations: 5,
    extensionCount: 0,
    maxExtensions: 3,
    extensionSize: 5,
    autoExtend: true,
    consecutiveFailures: 0,
    circuitBreakerThreshold: 3,
    minProgressLines: 1,
    totalCommits: 0,
    velocityHistory: [10],
    stucknessCount: 0,
    status: "running",
    loopStartCommit: "abc1234",
    testPassed: true,
    qualityGatePassed: true,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    ...overrides,
  };
}

describe("parseLoopArgs", () => {
  test("parses help flag and renders usage", () => {
    const res = parseLoopArgs(["--help"]);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.kind).toBe("help");
    expect(renderLoopHelp("4.1.0")).toContain("--max-iterations");
  });

  test("parses positional goal and flags", () => {
    const res = parseLoopArgs([
      "Build widget",
      "--max-iterations",
      "7",
      "--test-cmd",
      "bun test",
      "--effort",
      "high",
      "--agents",
      "2",
      "--local",
    ]);
    expect(res.ok).toBe(true);
    if (!res.ok || res.value.kind !== "run") return;
    expect(res.value.options.goal).toBe("Build widget");
    expect(res.value.options.maxIterations).toBe(7);
    expect(res.value.options.autoExtend).toBe(false);
    expect(res.value.options.useWorktree).toBe(true);
    expect(res.value.options.fallbackModel).toBe("sonnet");
  });

  test("--roles gives each role an agent; a copy cannot be resumed", () => {
    const parsed = (...args: string[]) => {
      const r = parseLoopArgs(["Goal", ...args]);
      if (!r.ok) return r.error;
      return r.value.kind === "run" ? r.value.options : "help";
    };
    expect(parsed("--roles", "api, ui,,tests")).toMatchObject({
      roles: ["api", "ui", "tests"],
      agents: 3,
      useWorktree: true,
    });
    expect(parsed("--agents", "9")).toContain("At most 8 agents");
    expect(parsed("--worktree", "--resume")).toContain("--resume goes on in the folder");
  });

  test("explicit --auto-extend re-enables extension with --max-iterations", () => {
    const res = parseLoopArgs(["Goal", "--max-iterations", "3", "--auto-extend"]);
    expect(res.ok).toBe(true);
    if (res.ok && res.value.kind === "run") expect(res.value.options.autoExtend).toBe(true);
  });

  test("--max-cost takes dollars above 0; without it only the daily cap applies (#9277)", () => {
    const cap = (args: string[]) => {
      const r = parseLoopArgs(["Goal", ...args]);
      return r.ok && r.value.kind === "run" ? r.value.options.maxCostUsd : "refused";
    };
    expect(cap([])).toBe(0);
    expect(cap(["--max-cost", "9.75"])).toBe(9.75);
    expect(cap(["--max-cost=4"])).toBe(4);
    for (const bad of ["0", "-1", "ten", ""]) expect(cap(["--max-cost", bad])).toBe("refused");
  });

  test("rejects missing goal without --resume, invalid effort, and goal-file conflict", () => {
    expect(parseLoopArgs([]).ok).toBe(false);
    expect(parseLoopArgs(["--resume"]).ok).toBe(true);
    expect(parseLoopArgs(["Goal", "--effort", "turbo"]).ok).toBe(false);
    expect(parseLoopArgs(["Goal", "--goal-file", "/tmp/g.txt"]).ok).toBe(false);
    expect(parseLoopArgs(["Goal", "--max-iterations", "0"]).ok).toBe(false);
    expect(parseLoopArgs(["Goal", "--unknown-flag"]).ok).toBe(false);
  });
});

describe("extractClaudeOutput & convergence", () => {
  test("extracts text and usage from JSON object, JSON array, NDJSON, and plain text", () => {
    const obj = extractClaudeOutput(
      JSON.stringify({
        type: "result",
        result: "Done LOOP_COMPLETE",
        total_cost_usd: 0.12,
        usage: { input_tokens: 100, output_tokens: 50 },
      }),
    );
    expect(obj.text).toBe("Done LOOP_COMPLETE");
    expect(obj.inputTokens).toBe(100);
    expect(obj.costUsd).toBe(0.12);
    expect(hasCompletionSignal(obj.text)).toBe(true);

    const arr = extractClaudeOutput(
      JSON.stringify([{ type: "init" }, { type: "result", result: "Array ok" }]),
    );
    expect(arr.text).toBe("Array ok");

    const ndjson = extractClaudeOutput('{"type":"init"}\n{"type":"result","result":"Stream ok"}\n');
    expect(ndjson.text).toBe("Stream ok");

    expect(extractClaudeOutput("plain response").text).toBe("plain response");
    expect(extractClaudeOutput("").text).toBe("(no output)");
  });

  test("a LOOP_COMPLETE counts when it is said, not when it is only named", () => {
    const said = [
      "LOOP_COMPLETE",
      "Tests pass.\n\n**LOOP_COMPLETE**",
      "All green — `LOOP_COMPLETE`.",
      "No test fails. LOOP_COMPLETE",
      "LOOP_COMPLETE: all four tests pass",
      "I did not touch the docs.\nLOOP_COMPLETE\nSee the commit.",
    ];
    for (const text of said) expect([text, hasCompletionSignal(text)]).toEqual([text, true]);
    // The last two are from the replay of #9222.
    const named = [
      "`LOOP_COMPLETE` is not justified yet",
      "I can't say LOOP_COMPLETE",
      "Once CI is green I will output LOOP_COMPLETE and stop",
      "two of the three locked tests still fail, so I'm not emitting `LOOP_COMPLETE`.",
      "AC-1 and AC-2 still fail, so this is not `LOOP_COMPLETE`.",
    ];
    for (const text of named) expect([text, hasCompletionSignal(text)]).toEqual([text, false]);
  });

  test("evaluates max iterations with auto-extension and hard cap", () => {
    expect(computeVelocityAvg([10, 20, 30])).toBe(20);
    const below = evaluateMaxIterations(makeState({ iteration: 2, maxIterations: 5 }), "");
    expect(below.stop).toBe(false);

    const ext = evaluateMaxIterations(
      makeState({ iteration: 5, maxIterations: 5, velocityHistory: [30, 25], extensionSize: 5 }),
      "working",
    );
    expect(ext.stop).toBe(false);
    expect(ext.extendedBy).toBe(8);
    expect(ext.nextMaxIterations).toBe(13);

    const capped = evaluateMaxIterations(
      makeState({ iteration: 5, maxIterations: 5, extensionCount: 3, maxExtensions: 3 }),
      "working",
    );
    expect(capped.stop).toBe(true);
    expect(capped.reason).toContain("Hard cap");

    const disabled = evaluateMaxIterations(
      makeState({ iteration: 5, maxIterations: 5, autoExtend: false }),
      "working",
    );
    expect(disabled.stop).toBe(true);
  });

  test("detects stuckness across repeated hashes and empty diffs", () => {
    const stuck = detectStuckness({
      iteration: 4,
      maxIterations: 10,
      testPassed: false,
      qualityGatePassed: true,
      diffLines: 0,
      recentLogs: ["same error line\nretry\n", "same error line\nretry\n"],
      samples: [
        { diffHash: "h1", errorHash: "err1", exitCode: 1 },
        { diffHash: "h1", errorHash: "err1", exitCode: 1 },
        { diffHash: "h1", errorHash: "err1", exitCode: 1 },
      ],
    });
    expect(stuck.stuck).toBe(true);
    expect(stuck.signals).toBeGreaterThanOrEqual(2);
    expect(stuck.hint.length).toBeGreaterThan(0);
  });
});

describe("loop-state helpers", () => {
  test("detects secret leaks and differential test gate regressions", () => {
    expect(
      detectSecretLeak("+ const k = 'ghp_123456789012345678901234567890123456';"),
    ).toHaveLength(1);
    expect(detectSecretLeak("+ const x = 42;")).toEqual([]);

    const noBase = evaluateTestGateDiff(false, "  ✗ suite-a", null, false);
    expect(noBase.passed).toBe(false);

    const preexisting = evaluateTestGateDiff(false, "  ✗ suite-old\n", "  ✗ suite-old\n", true);
    expect(preexisting.passed).toBe(true);
    expect(preexisting.preexisting).toBe(true);

    // A locked acceptance test is red on the base by design (ADR-0015): it still has to pass.
    for (const locked of ["scripts/suite-old.sh", "suite-old"]) {
      const out = "  ✗ suite-old\n";
      const r = evaluateTestGateDiff(false, out, out, true, [locked]);
      expect(r.passed).toBe(false);
      expect(r.newFailures).toEqual(["suite-old"]);
    }

    const regressed = evaluateTestGateDiff(
      false,
      "  ✗ suite-old\n  ✗ suite-new\n",
      "  ✗ suite-old\n",
      true,
    );
    expect(regressed.passed).toBe(false);
    expect(regressed.verdict).toBe("new-failures");
    expect(regressed.newFailures).toEqual(["suite-new"]);
  });

  test("round-trips loop-state markdown and builds prompt", () => {
    const st = makeState({ iteration: 3, totalCommits: 2, consecutiveFailures: 1 });
    const md = renderLoopStateMarkdown(st, "2026-12-10T00:00:00Z", ["### Iteration 3: pass"]);
    const parsed = parseLoopStateMarkdown(md);
    expect(parsed.runId).toBe("loop-1");
    expect(parsed.iteration).toBe(3);
    expect(parsed.totalCommits).toBe(2);
    expect(parsed.loopStartCommit).toBe("abc1234");

    const parsedArgs = parseLoopArgs(["Fix auth bug", "--audit"]);
    expect(parsedArgs.ok).toBe(true);
    if (parsedArgs.ok && parsedArgs.value.kind === "run") {
      const prompt = buildLoopPrompt(parsedArgs.value.options, st, {
        testFeedback: "test failed",
        stucknessHint: "try new approach",
        gitStatus: "M src/a.ts",
        recentLog: "abc fix",
        dodContent: "- tests pass",
      });
      expect(prompt).toContain("LOOP_COMPLETE");
      expect(prompt).toContain("test failed");
      expect(prompt).toContain("try new approach");
      // The builder of #9414 ran the full check twice, because its definition of done asked for it.
      const rule = prompt.indexOf("Do not run a full CI check");
      expect(rule).toBeGreaterThan(0);
      expect(rule).toBeLessThan(prompt.indexOf("## Definition of Done"));
    }
  });
});
