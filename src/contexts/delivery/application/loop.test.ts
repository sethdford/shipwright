import { describe, expect, test } from "bun:test";
import type { Durability } from "../../../shared/kernel/durability";
import type { AgentRunner } from "../../../shared/kernel/ports";
import { err, ok } from "../../../shared/kernel/result";
import { usageLimitLine } from "../../../shared/kernel/usage-limit-line";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { parseLoopArgs } from "../domain/loop-args";
import { extractClaudeOutput } from "../domain/loop-convergence";
import { LOOP_ACCOUNT_REFUSED, parseLoopUsage } from "../domain/stage-usage";
import type { RunLessonsPort, RunRepair } from "../lesson-ports";
import type { LoopGitPort, LoopPorts, TextArtifactStore } from "../loop-ports";
import { runLoop } from "./loop";
import { agentLine, deniedLines } from "./loop-iteration";

function makeStore(initial: Record<string, string> = {}): {
  store: TextArtifactStore;
  files: Map<string, string>;
} {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    files,
    store: {
      read: async (p) =>
        files.has(p) ? ok(files.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p, text) => {
        files.set(p, text);
        return ok(undefined);
      },
      exists: async (p) => files.has(p),
      remove: async (p) => {
        files.delete(p);
        return ok(undefined);
      },
      list: async () => ok([...files.keys()]),
    },
  };
}

function makePorts(opts: {
  responses: readonly string[];
  testResults?: readonly boolean[];
  insertions?: number;
  /** Every iteration leaves the same diff: the agent changes nothing after its first edit. */
  sameDiff?: boolean;
  diffText?: string | ((agentCalls: number) => string);
  budgetExhausted?: boolean;
  initialArtifacts?: Record<string, string>;
  durability?: Durability;
  fileContents?: Record<string, string>;
}): {
  ports: LoopPorts;
  durability: Durability;
  artifacts: Map<string, string>;
  commits: number[];
  diffBases: (string | undefined)[];
} {
  let clock = 1_700_000_000_000;
  const durability = opts.durability ?? createInMemoryDurability(() => clock);
  const { store, files } = makeStore(opts.initialArtifacts);
  const commits: number[] = [];
  const diffBases: (string | undefined)[] = [];
  let agentCall = 0;
  let testCall = 0;

  const agent: AgentRunner = {
    decide: async () =>
      err({
        kind: "execution",
        message: "unused",
        usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
      }),
    runTask: async () => {
      const text = opts.responses[Math.min(agentCall++, opts.responses.length - 1)] ?? "";
      return ok({
        summary: text,
        usage: { costUsd: 0.05, inputTokens: 200, outputTokens: 80, durationMs: 10 },
        turns: 1,
        sessionId: "sess-1",
      });
    },
  };

  const git: LoopGitPort = {
    isGitRepo: async () => true,
    repoRoot: async () => ok("/repo"),
    headSha: async () => ok("deadbeef00000000000000000000000000000000"),
    diffStatInsertions: async (_cwd, base) => {
      diffBases.push(base);
      return opts.insertions ?? 10;
    },
    diffText: async (_cwd, base) => {
      diffBases.push(base);
      const d = opts.diffText;
      return typeof d === "function" ? d(agentCall) : (d ?? "+ export const ok = true;\n");
    },
    diffHash: async (_cwd, base) => {
      diffBases.push(base);
      return opts.sameDiff ? "hash-same" : `hash-${agentCall}`;
    },
    statusShort: async () => "M src/a.ts",
    recentLog: async () => "deadbee init",
    commitCount: async () => commits.length,
    autoCommit: async () => {
      commits.push(agentCall);
      return ok(true);
    },
  };

  const ports: LoopPorts = {
    durability,
    agent,
    commands: {
      run: async () => {
        const passed = opts.testResults
          ? (opts.testResults[Math.min(testCall++, opts.testResults.length - 1)] ?? true)
          : true;
        return ok({ passed, timedOut: false, tail: passed ? "all passed" : "FAIL: expected 1" });
      },
    },
    git,
    artifacts: store,
    files: {
      readText: async (p) =>
        opts.fileContents?.[p] !== undefined
          ? ok(opts.fileContents[p] ?? "")
          : err({ kind: "not_found", message: p }),
    },
    costs: { record: async () => {} },
    budget: {
      checkDailyBudget: async () =>
        ok({
          exhausted: opts.budgetExhausted ?? false,
          spentUsd: opts.budgetExhausted ? 10 : 1,
          limitUsd: 10,
        }),
    },
    now: () => (clock += 1000),
    sleep: async () => {},
    cwd: () => "/repo",
    checkClaudeAvailable: async () => true,
  };
  return { ports, durability, artifacts: files, commits, diffBases };
}

function mustParse(args: readonly string[]) {
  const r = parseLoopArgs(args);
  if (!r.ok || r.value.kind !== "run") throw new Error("expected run args");
  return r.value.options;
}

describe("runLoop (durable)", () => {
  test("completes on LOOP_COMPLETE, journals events, and commits via SideEffects", async () => {
    const { ports, durability, artifacts, commits } = makePorts({
      responses: ["Implemented feature.\nLOOP_COMPLETE"],
    });
    const out: string[] = [];
    const res = await runLoop(mustParse(["Add widget", "--test-cmd", "bun test"]), ports, (l) =>
      out.push(l),
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.status).toBe("complete");
    expect(res.value.exitCode).toBe(0);
    const { inputTokens, outputTokens, costUsd } = res.value;
    expect(parseLoopUsage(out.join("\n"))).toEqual({ inputTokens, outputTokens, costUsd });
    expect(commits).toHaveLength(1);
    expect(artifacts.has("/repo/.claude/loop-state.md")).toBe(true);

    const events = await durability.journal.read(res.value.runId);
    expect(events.ok).toBe(true);
    if (events.ok) {
      const types = events.value.map((e) => e.type);
      expect(types).toContain("loop.started");
      expect(types).toContain("loop.iteration");
      expect(types).toContain("loop.test_gate");
      expect(types).toContain("loop.completed");
    }
  });

  test("the engineer reads what a person writes to the pipeline run, and the pipeline hears of it", async () => {
    const { ports, durability } = makePorts({
      responses: ["Half done.", "All done.\nLOOP_COMPLETE"],
    });
    const goals: string[] = [];
    const agent: AgentRunner = {
      ...ports.agent,
      runTask: async (spec) => {
        goals.push(spec.data ?? "");
        const signal = { runId: "pipeline-1", name: "person-note", payload: { text: "Use UTC" } };
        if (goals.length === 1) await durability.signals.send(signal);
        return ports.agent.runTask(spec);
      },
    };
    const args = mustParse(["Add widget", "--test-cmd", "bun test"]);
    const res = await runLoop(args, { ...ports, agent, pipelineRunId: "pipeline-1" }, () => {});
    expect(res.ok && res.value.status).toBe("complete");
    expect(goals).toHaveLength(2);
    expect(goals[0]).not.toContain("Use UTC");
    expect(goals[1]).toContain("- Use UTC");
    const passedOn = await durability.signals.take("pipeline-1", "person-note:heard");
    expect(passedOn.ok && passedOn.value?.payload).toEqual({ text: "Use UTC" });
  });

  test("measures progress and scans secrets from the loop's start commit, not HEAD (#9060)", async () => {
    // The builder may `git commit`; a diff against HEAD then read its work as no progress.
    const { ports, diffBases } = makePorts({ responses: ["Implemented.\nLOOP_COMPLETE"] });
    const res = await runLoop(mustParse(["Add widget", "--test-cmd", "bun test"]), ports, () => {});
    expect(res.ok).toBe(true);
    expect(diffBases.length).toBeGreaterThanOrEqual(3);
    expect(new Set(diffBases)).toEqual(new Set(["deadbeef00000000000000000000000000000000"]));
  });

  test("prints what the agent returned each iteration, error text included (#9060)", async () => {
    const { ports } = makePorts({ responses: ["Implemented feature.\nLOOP_COMPLETE"] });
    const out: string[] = [];
    await runLoop(mustParse(["Add widget", "--test-cmd", "bun test"]), ports, (l) => out.push(l));
    expect(out).toContain("  Agent: ok — Implemented feature. LOOP_COMPLETE");
    expect(agentLine({ exitCode: 1, outputText: "reached max turns" })).toBe(
      "  Agent: error — reached max turns",
    );
    expect(agentLine({ exitCode: 1, outputText: "" })).toBe("  Agent: error — (no output)");
  });

  test("names the commands the agent policy refused (#4566)", () => {
    const permission_denials = [
      { tool_name: "Bash", tool_input: { command: "git status;\n echo $?" } },
      { tool_name: "Edit", tool_input: { file_path: ".github/x.yml" } },
    ];
    const raw = JSON.stringify({ type: "result", result: "ok", permission_denials });
    expect(deniedLines(extractClaudeOutput(raw).denied)).toEqual([
      "  Refused by the agent policy: 2 call(s)",
      "    Bash: git status; echo $?",
      "    Edit: .github/x.yml",
    ]);
    expect(deniedLines(extractClaudeOutput('{"result":"ok"}').denied)).toEqual([]);
  });

  test("ends as already_done, not stuck, when the goal is met with no change (#9060)", async () => {
    const say = "Checked: fix exists.\nALREADY_DONE: dashboard/stages.ts:12 already lists steward";
    const { ports, commits } = makePorts({ responses: [say], insertions: 0 });
    const out: string[] = [];
    const res = await runLoop(mustParse(["Fix it", "--test-cmd", "bun test"]), ports, (l) =>
      out.push(l),
    );
    expect(res.ok && res.value.status === "already_done" && res.value.exitCode === 0).toBe(true);
    expect(commits).toHaveLength(0);
    expect(out).toContain(
      "✓ ALREADY_DONE accepted on iteration 1: dashboard/stages.ts:12 already lists steward",
    );
    const changed = makePorts({ responses: [say, "LOOP_COMPLETE"], insertions: 5 });
    const res2 = await runLoop(
      mustParse(["Fix it", "--test-cmd", "bun test"]),
      changed.ports,
      () => {},
    );
    expect(res2.ok && res2.value.status).toBe("complete");
  });

  test("recovers from test failure on iteration 1 and succeeds on iteration 2", async () => {
    const out: string[] = [];
    const { ports } = makePorts({
      responses: ["First try LOOP_COMPLETE", "Fixed test!\nLOOP_COMPLETE"],
      testResults: [false, true],
    });
    const res = await runLoop(
      mustParse(["Fix tests", "--test-cmd", "bun test", "--max-iterations", "3"]),
      ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status === "complete" && res.value.iterations === 2).toBe(true);
    const failures = out.filter((l) => l.includes("Tests failed"));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("    FAIL: expected 1");
  });

  test("an iteration that leaves the diff as it was is no progress, however big the diff (#9277)", async () => {
    const lines: string[] = [];
    const idle = await runLoop(
      mustParse(["Stuck", "--test-cmd", "false", "--max-iterations", "20"]),
      makePorts({
        responses: ["nothing to change"],
        testResults: [false],
        insertions: 49,
        sameDiff: true,
      }).ports,
      (l) => lines.push(l),
    );
    expect(idle.ok && idle.value.status).toBe("circuit_breaker");
    expect(idle.ok && idle.value.iterations).toBeLessThan(6);
    expect(lines.join("\n")).toContain("progress: none: nothing changed since the last iteration");
  });

  test("green tests and no LOOP_COMPLETE, with nothing changing, end the loop (#9277)", async () => {
    const idle = await runLoop(
      mustParse(["Cannot finish", "--max-iterations", "20"]),
      makePorts({
        responses: ["the check fails for a reason I cannot change"],
        insertions: 49,
        sameDiff: true,
      }).ports,
      () => {},
    );
    expect(idle.ok && idle.value.status).toBe("circuit_breaker");
    expect(idle.ok && idle.value.iterations).toBeLessThan(6);
  });

  test("--max-cost stops the loop once it has spent the run's budget (#9277)", async () => {
    const lines: string[] = [];
    const capped = await runLoop(
      mustParse(["Never finishes", "--max-iterations", "20", "--max-cost", "0.12"]),
      makePorts({ responses: ["still working"], insertions: 40 }).ports,
      (l) => lines.push(l),
    );
    expect(capped.ok && capped.value.status).toBe("budget_exhausted");
    expect(capped.ok && capped.value.iterations).toBeLessThan(6);
    expect(lines.join("\n")).toMatch(/Run budget spent \(\$0\.1\d \/ \$0\.12\)/);
  });

  test("stops on max iterations, circuit breaker, budget exhaustion, and secret leak", async () => {
    const maxCap = await runLoop(
      mustParse(["Never finishes", "--max-iterations", "2"]),
      makePorts({ responses: ["still working"] }).ports,
      () => {},
    );
    expect(
      maxCap.ok && maxCap.value.status === "max_iterations" && maxCap.value.exitCode === 1,
    ).toBe(true);

    const breaker = await runLoop(
      mustParse(["Stuck", "--test-cmd", "false", "--max-iterations", "10"]),
      makePorts({ responses: ["nope"], testResults: [false], insertions: 0 }).ports,
      () => {},
    );
    expect(breaker.ok && breaker.value.status === "circuit_breaker").toBe(true);

    const budget = await runLoop(
      mustParse(["Expensive"]),
      makePorts({ responses: ["LOOP_COMPLETE"], budgetExhausted: true }).ports,
      () => {},
    );
    expect(budget.ok && budget.value.status === "budget_exhausted").toBe(true);

    const leak = await runLoop(
      mustParse(["Leak", "--max-iterations", "1"]),
      makePorts({
        responses: ["LOOP_COMPLETE"],
        diffText: "+ const t = 'ghp_123456789012345678901234567890123456';",
      }).ports,
      () => {},
    );
    expect(leak.ok && leak.value.status === "max_iterations").toBe(true);
  });

  test("a flagged diff that is cleaned up no longer blocks LOOP_COMPLETE (#4566)", async () => {
    const out: string[] = [];
    const res = await runLoop(
      mustParse(["Leak", "--max-iterations", "3", "--test-cmd", "bun test"]),
      makePorts({
        responses: ["LOOP_COMPLETE"],
        diffText: (n) =>
          n === 1 ? "+ const t = 'ghp_123456789012345678901234567890123456';" : "+ ok\n",
      }).ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status).toBe("complete");
    expect(out.some((l) => l.includes("LOOP_COMPLETE refused by the quality gate"))).toBe(true);
  });

  test("an agent that leaves the same token in its diff ends the loop", async () => {
    const out: string[] = [];
    const res = await runLoop(
      mustParse(["Leak", "--max-iterations", "20", "--test-cmd", "bun test"]),
      makePorts({
        responses: ["LOOP_COMPLETE"],
        diffText: (n) => `+ ${n}: const t = 'ghp_123456789012345678901234567890123456';`,
      }).ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status).toBe("circuit_breaker");
    expect(res.ok && res.value.iterations).toBeLessThan(6);
    expect(out.join("\n")).toContain("the quality gate refused");
  });

  test("a large removal finishes only when the goal asks for one (#8950)", async () => {
    const diffText = Array.from({ length: 500 }, (_, i) => `-const old${i} = ${i};`).join("\n");
    const run = (goal: string) =>
      runLoop(
        mustParse([goal, "--max-iterations", "1", "--no-auto-extend", "--test-cmd", "bun test"]),
        makePorts({ responses: ["LOOP_COMPLETE"], diffText }).ports,
        () => {},
      );
    const asked = await run("Remove the legacy parser");
    expect(asked.ok && asked.value.status).toBe("complete");
    const unasked = await run("Fix the parser");
    expect(unasked.ok && unasked.value.status).toBe("max_iterations");
  });

  test("honors --goal-file, --resume, and durable cancel signal", async () => {
    const durability = createInMemoryDurability(() => 1_700_000_000_000);
    await durability.signals.send({ runId: "loop-resumed", name: "cancel", payload: {} });
    const { ports } = makePorts({
      responses: ["LOOP_COMPLETE"],
      durability,
      initialArtifacts: {
        "/repo/.claude/loop-state.md":
          '---\nrun_id: "loop-resumed"\ngoal: "Old goal"\niteration: 2\n---\n',
      },
      fileContents: { "/tmp/goal.txt": "Goal from file" },
    });
    const cancelled = await runLoop(mustParse(["--resume"]), ports, () => {});
    expect(cancelled.ok && cancelled.value.status === "cancelled").toBe(true);

    const fromFile = await runLoop(
      mustParse(["--goal-file", "/tmp/goal.txt"]),
      makePorts({
        responses: ["LOOP_COMPLETE"],
        fileContents: { "/tmp/goal.txt": "Goal from file" },
      }).ports,
      () => {},
    );
    expect(fromFile.ok && fromFile.value.status === "complete").toBe(true);
  });

  test("records SHIPWRIGHT-PROGRESS verdicts and stops early on stalled test signal even with diff growth", async () => {
    const recorded: string[] = [];
    const { ports } = makePorts({
      responses: ["try 1", "try 2", "try 3", "try 4"],
      testResults: [false, false, false, false],
      insertions: 50,
    });
    const res = await runLoop(
      mustParse(["Fix red tests", "--test-cmd", "bun test", "--max-iterations", "10"]),
      {
        ...ports,
        progressMarker: {
          record: async (verdict) => {
            recorded.push(verdict);
          },
        },
      },
      () => {},
    );
    expect(res.ok && res.value.status === "circuit_breaker" && res.value.iterations === 3).toBe(
      true,
    );
    expect(recorded.at(-1)).toBe("stalled");
  });
});

describe("what counts as complete", () => {
  const args = ["Add widget", "--test-cmd", "bun test"];

  /** A clock that moves only when something waits, and an agent whose turn takes `turnMs`. */
  function slowAgentPorts(turnMs: number, canRenew: boolean) {
    let clock = 1_700_000_000_000;
    const sleep = async (ms: number): Promise<void> => {
      clock += ms;
      await Promise.resolve();
    };
    const real = createInMemoryDurability(() => clock);
    let beats = 0;
    const heartbeat: typeof real.queue.heartbeat = (fence, ms) =>
      canRenew || beats++ === 0 ? real.queue.heartbeat(fence, ms) : real.queue.heartbeat(fence, 0);
    const durability: Durability = {
      ...real,
      queue: {
        enqueue: (...a) => real.queue.enqueue(...a),
        claim: (...a) => real.queue.claim(...a),
        complete: (...a) => real.queue.complete(...a),
        outcome: (id) => real.queue.outcome(id),
        heartbeat,
      },
    };
    const base = makePorts({ responses: ["LOOP_COMPLETE"], durability });
    const agent: AgentRunner = {
      decide: base.ports.agent.decide,
      runTask: async (task) => {
        const end = clock + turnMs;
        while (clock < end) await sleep(1000);
        return base.ports.agent.runTask(task);
      },
    };
    return { ...base, ports: { ...base.ports, agent, sleep, now: () => clock } };
  }

  test("an agent turn longer than the lease keeps it, commits and journals", async () => {
    const { ports, commits, durability } = slowAgentPorts(20 * 60_000, true);
    const res = await runLoop(mustParse(args), ports, () => {});
    expect(res.ok && res.value.status).toBe("complete");
    expect(commits).toHaveLength(1);
    const events = await durability.journal.read(res.ok ? res.value.runId : "");
    expect(events.ok && events.value.map((e) => e.type)).toContain("loop.completed");
  });

  test("a lost lease ends as failed, never as complete without a commit", async () => {
    const { ports, commits } = slowAgentPorts(20 * 60_000, false);
    const out: string[] = [];
    const res = await runLoop(mustParse(args), ports, (l) => out.push(l));
    expect(res.ok && res.value.status === "failed" && res.value.exitCode === 1).toBe(true);
    expect(commits).toHaveLength(0);
    expect(out.join("\n")).toContain("not committed (this run lost its lease");
  });

  test("a failed commit ends as failed", async () => {
    const { ports } = makePorts({ responses: ["LOOP_COMPLETE"] });
    const autoCommit = async () => err({ kind: "failed" as const, message: "no identity" });
    const out: string[] = [];
    const res = await runLoop(
      mustParse(args),
      { ...ports, git: { ...ports.git, autoCommit } },
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status).toBe("failed");
    expect(out.join("\n")).toContain("not committed (no identity)");
  });

  test("ends at once, before the tests, when the model refuses the account (#4121)", async () => {
    const { ports, commits } = makePorts({ responses: [""] });
    const usage = { costUsd: 0.01, inputTokens: 5, outputTokens: 1, durationMs: 10 };
    let calls = 0;
    const agent: AgentRunner = {
      decide: ports.agent.decide,
      runTask: async () => {
        calls += 1;
        return err({ kind: "auth", message: "You've hit your weekly limit", usage });
      },
    };
    let testRuns = 0;
    const commands: LoopPorts["commands"] = {
      run: (...a) => {
        testRuns += 1;
        return ports.commands.run(...a);
      },
    };
    const out: string[] = [];
    const res = await runLoop(mustParse(args), { ...ports, agent, commands }, (l) => out.push(l));
    expect(res.ok && res.value).toMatchObject({ status: "failed", iterations: 1, costUsd: 0.01 });
    expect([calls, testRuns, commits.length]).toEqual([1, 0, 0]);
    expect(out).toContain("  Agent: error — You've hit your weekly limit");
    expect(out).toContain(LOOP_ACCOUNT_REFUSED);
  });

  test("ends at once, and says so on its own line, when a usage limit stops it (#119)", async () => {
    const { ports } = makePorts({ responses: [""] });
    const usage = { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };
    const message = "5-hour limit reached – resets 3pm (UTC)";
    let calls = 0;
    const agent: AgentRunner = {
      decide: ports.agent.decide,
      runTask: async () => {
        calls += 1;
        return err({ kind: "usage_limit", message, usage });
      },
    };
    const out: string[] = [];
    const res = await runLoop(mustParse(args), { ...ports, agent }, (l) => out.push(l));
    expect(res.ok && res.value).toMatchObject({ status: "failed", iterations: 1 });
    expect(calls).toBe(1);
    expect(out).toContain(usageLimitLine(message));
    expect(out).not.toContain(LOOP_ACCOUNT_REFUSED);
  });

  test("LOOP_COMPLETE with nothing changed is refused until the breaker trips", async () => {
    const { ports, commits } = makePorts({
      responses: ["LOOP_COMPLETE"],
      insertions: 0,
      diffText: "",
    });
    const statusShort = async () => "?? .claude/loop-state.md";
    const goals: string[] = [];
    const agent: AgentRunner = {
      decide: ports.agent.decide,
      runTask: (task) => {
        goals.push(JSON.stringify(task));
        return ports.agent.runTask(task);
      },
    };
    const res = await runLoop(
      mustParse(args),
      { ...ports, agent, git: { ...ports.git, statusShort } },
      () => {},
    );
    expect(res.ok && res.value.status).toBe("circuit_breaker");
    expect(res.ok && res.value.iterations).toBeLessThan(6);
    expect(goals[1]).toContain("nothing in the repository has changed");
    expect(commits).toHaveLength(0);
  });

  test("a new untracked file or a binary change counts as work", async () => {
    for (const [diffText, status] of [
      ["", "?? src/new.ts"],
      ["Binary files a/x.png and b/x.png differ", "M x.png"],
    ] as const) {
      const { ports, commits } = makePorts({
        responses: ["LOOP_COMPLETE"],
        insertions: 0,
        diffText,
      });
      const git = { ...ports.git, statusShort: async () => status };
      const res = await runLoop(mustParse(args), { ...ports, git }, () => {});
      expect(res.ok && res.value.status).toBe("complete");
      expect(commits).toHaveLength(1);
    }
  });
});

test("hears an objection to a locked test that the project's own test command leaves out (#9222)", async () => {
  const { ports } = makePorts({
    responses: [
      "AC-1 still fails, so this is not `LOOP_COMPLETE`.\nLOCKED_TEST_WRONG: AC-1 expects a design call",
    ],
  });
  const runLocked = async () => ok({ passed: false, output: "a.test.ts: AC-1 failed" });
  const parsed = parseLoopArgs(["Do it", "--test-cmd", "npm test"], {
    SW_TG_LOCKED_TESTS: "a.test.ts",
    SW_LOOP_LOCK_FILE: "/state/lock.json",
  });
  if (!parsed.ok || parsed.value.kind !== "run") throw new Error("expected run args");
  const out: string[] = [];
  const res = await runLoop(parsed.value.options, { ...ports, lockedTests: { runLocked } }, (l) =>
    out.push(l),
  );
  expect(res.ok && [res.value.status, res.value.iterations]).toEqual(["failed", 1]);
  expect(out).toContain("✗ LOCKED_TEST_WRONG: AC-1 expects a design call");
});

describe("runLoop learns from failed checks (ADR-0048)", () => {
  type Hashes = Readonly<Record<string, string>>;

  async function learn(testResults: readonly boolean[], hashes: readonly Hashes[], extra = {}) {
    const { ports } = makePorts({
      responses: ["Tried one way.", "Read exp from the payload. LOOP_COMPLETE"],
      testResults,
    });
    const repairs: RunRepair[] = [];
    const results: unknown[] = [];
    const prompts: string[] = [];
    let snapshot = 0;
    const lessons: RunLessonsPort = {
      recall: async (_run, q) => (q.error ? "LESSON FOR ERROR" : `LESSON FOR ${q.task}`),
      lastAttempt: async () => "",
      attemptEnded: async () => {},
      checkFailed: async () => {},
      repaired: async (_run, r) => void repairs.push(r),
      finished: async (_run, r) => void results.push(r),
    };
    const agent: AgentRunner = {
      ...ports.agent,
      runTask: (req) => {
        prompts.push(JSON.stringify(req));
        return ports.agent.runTask(req);
      },
    };
    const changedFileHashes = async () => hashes[Math.min(snapshot++, hashes.length - 1)] ?? {};
    const git = { ...ports.git, changedFileHashes };
    const opts = { ...mustParse(["Add JWT", "--test-cmd", "bun test"]), ...extra };
    const res = await runLoop(opts, { ...ports, agent, git, lessons }, () => {});
    return { repairs, results, prompts, status: res.ok && res.value.status };
  }

  test("keeps the edit that made the tests pass, and only the files it changed", async () => {
    const before = { "src/a.ts": "1", "src/jwt.ts": "1" };
    const r = await learn([false, true], [before, { ...before, "src/jwt.ts": "2" }]);
    expect(r.status).toBe("complete");
    expect(r.repairs).toEqual([
      {
        stage: "build",
        error: expect.stringContaining("expected 1"),
        fix: "Read exp from the payload.",
        files: ["src/jwt.ts"],
      },
    ]);
    expect(r.results).toMatchObject([{ success: true, repairs: 1 }]);
  });

  test("puts lessons for the task in the first prompt and for the failure in the next", async () => {
    const { prompts } = await learn([false, true], [{ a: "1" }, { a: "2" }]);
    expect(prompts[0]).toContain("LESSON FOR Add JWT");
    expect(prompts[1]).toContain("LESSON FOR ERROR");
  });

  test("learns nothing when the tests pass again without an edit", async () => {
    expect((await learn([false, true], [{ a: "1" }])).repairs).toEqual([]);
  });

  test("learns nothing from an acceptance test that waits for the feature", async () => {
    const locked = { lockedTests: ["FAIL"] };
    expect((await learn([false, true], [{ a: "1" }, { a: "2" }], locked)).repairs).toEqual([]);
  });
});
