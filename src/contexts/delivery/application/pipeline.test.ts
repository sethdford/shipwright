import { describe, expect, test } from "bun:test";
import { err, ok } from "../../../shared/kernel/result";
import { goOnSignal } from "../../../shared/kernel/run-signals";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import { parsePipelineArgs } from "../domain/pipeline-args";
import type { PipelinePorts } from "../pipeline-ports";
import { runPipelineCommand } from "./pipeline";

function mustParse(args: readonly string[]) {
  const r = parsePipelineArgs(args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("runPipelineCommand (durable)", () => {
  test("executes full pipeline with ADR-0011 handoff, fenced PR, cost recording, and cleanup", async () => {
    const env = makePipelinePorts();
    const out: string[] = [];
    const res = await runPipelineCommand(
      mustParse(["start", "--goal", "Add JWT", "--skip-gates"]),
      env.ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status === "complete" && res.value.exitCode === 0).toBe(true);
    expect(env.getHandoffApplied()).toBe(1);
    expect(env.prCreated).toHaveLength(1);
    expect(env.recordedCosts).toHaveLength(env.getAgentCalls());
    expect(env.artifacts.get("/repo/.claude/pipeline-state.md")).toContain("status: idle");
  });

  test("refuses to start against a base branch that does not exist", async () => {
    const env = makePipelinePorts();
    const git = { ...env.ports.git, resolveBase: async () => null };
    const out: string[] = [];
    const res = await runPipelineCommand(
      mustParse(["start", "--goal", "Add JWT", "--skip-gates"]),
      { ...env.ports, git },
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status).toBe("failed");
    expect(env.getAgentCalls()).toBe(0);
    expect(out.join("\n")).toContain('base branch "main" does not exist');
  });

  test("pauses at approve gate, approves via durable Signal, and finishes on resume", async () => {
    const durability = createInMemoryDurability(() => 1_700_000_000_000);
    const env = makePipelinePorts({ durability });
    const paused = await runPipelineCommand(
      mustParse(["start", "--goal", "Gated feature"]),
      env.ports,
      () => {},
    );
    expect(paused.ok && paused.value.status === "waiting_approval").toBe(true);

    const approved = await runPipelineCommand(mustParse(["approve", "plan"]), env.ports, () => {});
    expect(approved.ok && approved.value.exitCode === 0).toBe(true);

    const resumed = await runPipelineCommand(mustParse(["resume"]), env.ports, () => {});
    expect(resumed.ok && resumed.value.status === "complete").toBe(true);
  });

  test("an approval tells the daemon to go on, unless a person resumes the run first", async () => {
    const durability = createInMemoryDurability(() => 1_700_000_000_000);
    const { ports } = makePipelinePorts({ durability });
    const run = (...args: string[]) => runPipelineCommand(mustParse(args), ports, () => {});
    const paused = await run("start", "--goal", "Gated feature");
    const runId = paused.ok ? (paused.value.runId ?? "") : "";
    const goOn = () => durability.signals.take(runId, goOnSignal("plan"));
    await run("approve", "plan");
    expect(await goOn()).toMatchObject({ ok: true, value: { runId } });
    await run("approve", "plan");
    await run("resume");
    expect(await goOn()).toMatchObject({ ok: true, value: null });
  });

  const start = ["start", "--goal", "Resume me", "--skip-gates", "--self-heal", "0"];

  test("resume runs a failed test stage again before review and PR", async () => {
    const env = makePipelinePorts({ testResults: [false, false, true] });
    const first = await runPipelineCommand(mustParse(start), env.ports, () => {});
    expect(first.ok && first.value.status).toBe("failed");

    const resume = mustParse(["resume", "--skip-gates", "--self-heal", "0"]);
    const still = await runPipelineCommand(resume, env.ports, () => {});
    expect(still.ok && still.value.status).toBe("failed");
    expect(env.prCreated).toHaveLength(0);

    const out: string[] = [];
    const fixed = await runPipelineCommand(resume, env.ports, (l) => out.push(l));
    expect(fixed.ok && fixed.value.status).toBe("complete");
    expect(out.filter((l) => l.startsWith("▸ Stage"))).toEqual([
      "▸ Stage: test",
      "▸ Stage: review",
      "▸ Stage: pr",
    ]);
    expect(env.getHandoffApplied()).toBe(1);
  });

  test("resume after a crash in build builds, and keeps the issue text", async () => {
    const crash = { armed: true };
    const env = makePipelinePorts({ crashInBuild: crash });
    const args = ["start", "--issue", "7", "--skip-gates", "--self-heal", "0"];
    const first = await runPipelineCommand(mustParse(args), env.ports, () => {});
    expect(first.ok).toBe(false);
    expect(env.artifacts.get("/repo/.claude/pipeline-state.md")).toContain("build: running");

    crash.armed = false;
    const prompts: string[] = [];
    const runBuildLoop: PipelinePorts["loopRunner"]["runBuildLoop"] = async (req) => {
      prompts.push(req.goal);
      return ok({ output: "LOOP_COMPLETE" });
    };
    const ports = { ...env.ports, loopRunner: { runBuildLoop } };
    const res = await runPipelineCommand(mustParse(["resume", "--skip-gates"]), ports, () => {});
    expect(res.ok && res.value.status).toBe("complete");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Add JWT");
    expect(env.prCreated).toHaveLength(1);
  });

  test("resume pushes again when the branch moved on after a failed PR", async () => {
    const env = makePipelinePorts();
    const at = (head: string, prOk: boolean): PipelinePorts => ({
      ...env.ports,
      git: { ...env.ports.git, headSha: async () => ok(head.repeat(40)) },
      githubWriter: {
        ...env.ports.githubWriter,
        ...(prOk
          ? {}
          : { createPullRequest: async () => err({ kind: "failed" as const, message: "502" }) }),
      },
    });
    const first = await runPipelineCommand(mustParse(start), at("a", false), () => {});
    expect(first.ok && first.value.status).toBe("failed");
    const resume = mustParse(["resume", "--skip-gates"]);
    const res = await runPipelineCommand(resume, at("b", true), () => {});
    expect(res.ok && res.value.status).toBe("complete");
    expect(new Set(env.pushKeys).size).toBe(2);
    expect(env.prCreated).toHaveLength(1);
  });

  test("a build that changed nothing fails instead of opening an empty PR", async () => {
    const env = makePipelinePorts({ patches: [false], diffStat: "" });
    const out: string[] = [];
    const res = await runPipelineCommand(mustParse(start), env.ports, (l) => out.push(l));
    expect(res.ok && res.value.status).toBe("failed");
    expect(out.join("\n")).toContain("build changed nothing");
    expect(env.prCreated).toHaveLength(0);
  });

  test("a proof report stops the PR only when it is about this commit", async () => {
    const report = (commitSha: string) =>
      JSON.stringify({ solver: "z3", verdict: "counterexample", counterexamples: 1, commitSha });
    const runWith = async (commitSha: string) => {
      const env = makePipelinePorts();
      const path = "/repo/.claude/pipeline-artifacts/formal-proof.json";
      env.artifacts.set(path, report(commitSha));
      const out: string[] = [];
      const res = await runPipelineCommand(mustParse(start), env.ports, (l) => out.push(l));
      return { status: res.ok && res.value.status, prs: env.prCreated.length, out: out.join("\n") };
    };
    const current = await runWith("1".repeat(40));
    expect(current).toMatchObject({ status: "failed", prs: 0 });
    expect(current.out).toContain("the formal proof has 1 counterexample(s)");

    const stale = await runWith("9".repeat(40));
    expect(stale).toMatchObject({ status: "complete", prs: 1 });
    expect(stale.out).toContain(
      "This change is not proven; the merge rule decides whether a person must review it.",
    );
  });

  test("locked acceptance tests on the branch do not make an empty build look like work", async () => {
    const env = makePipelinePorts({ patches: [false] });
    const tests = ["tests/widget.acceptance.test.ts"];
    const git = { ...env.ports.git, changedFiles: async () => tests };
    const acceptance = fakeAcceptance({ prepared: { status: "locked", tests } });
    const ports = { ...env.ports, git, acceptance };
    const out: string[] = [];
    const res = await runPipelineCommand(mustParse(start), ports, (l) => out.push(l));
    expect(res.ok && res.value.status).toBe("failed");
    expect(out.join("\n")).toContain("build changed nothing");
  });

  test("a repair that changes nothing is judged again by the gates", async () => {
    const env = makePipelinePorts({ patches: [true, false], testResults: [false, true] });
    let builds = 0;
    const output = "✓ ALREADY_DONE accepted on iteration 1: the branch has it";
    env.ports.loopRunner.runBuildLoop = async () =>
      ok({ output: ++builds === 1 ? "LOOP_COMPLETE" : output });
    const args = ["start", "--goal", "Flaky", "--skip-gates", "--self-heal", "1"];
    const res = await runPipelineCommand(mustParse(args), env.ports, () => {});
    expect(res.ok && res.value.status).toBe("complete");
    expect(env.getHandoffApplied()).toBe(2);
  });

  test("self-heals failing tests and records cost even when pipeline ultimately fails", async () => {
    const recovered = makePipelinePorts({ testResults: [false, true] });
    const r1 = await runPipelineCommand(
      mustParse(["start", "--goal", "Flaky", "--skip-gates", "--self-heal", "1"]),
      recovered.ports,
      () => {},
    );
    expect(r1.ok && r1.value.status === "complete").toBe(true);
    expect(recovered.getHandoffApplied()).toBe(2);

    const failed = makePipelinePorts({ testResults: [false] });
    const r2 = await runPipelineCommand(
      mustParse(["start", "--goal", "Broken", "--skip-gates", "--self-heal", "0"]),
      failed.ports,
      () => {},
    );
    expect(r2.ok && r2.value.status === "failed" && r2.value.exitCode === 1).toBe(true);
    expect(failed.recordedCosts).toHaveLength(failed.getAgentCalls());
  });

  test("review fails closed on an empty report or one without a VERDICT line", async () => {
    for (const reviewSummary of ["", "# Review\nLooks good."]) {
      const env = makePipelinePorts({ reviewSummary });
      const res = await runPipelineCommand(
        mustParse(["start", "--goal", "Quiet reviewer", "--skip-gates", "--self-heal", "0"]),
        env.ports,
        () => {},
      );
      expect(res.ok && res.value.status === "failed").toBe(true);
      expect(env.prCreated).toHaveLength(0);
    }
  });

  test("a spent daily budget stops the run before any agent stage spends", async () => {
    const env = makePipelinePorts({ budgetExhausted: true });
    const out: string[] = [];
    const res = await runPipelineCommand(
      mustParse(["start", "--goal", "Over budget", "--skip-gates", "--self-heal", "0"]),
      env.ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status === "failed").toBe(true);
    expect(env.getAgentCalls()).toBe(0);
    expect(out.join("\n")).toContain(
      "Daily budget exhausted ($2.14 of $1.00 spent); not starting plan",
    );
  });

  test("a budget that runs out before review does not send the change back to a build", async () => {
    const env = makePipelinePorts();
    const out: string[] = [];
    const spent = { exhausted: true, spentUsd: 2.14, limitUsd: 1 };
    const plenty = { exhausted: false, spentUsd: 0, limitUsd: 1 };
    const checkDailyBudget = async () =>
      ok(out.some((l) => l.includes("Stage: review")) ? spent : plenty);
    const ports = { ...env.ports, budget: { checkDailyBudget } };
    const res = await runPipelineCommand(
      mustParse(["start", "--goal", "Over budget", "--skip-gates"]),
      ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status === "failed").toBe(true);
    expect(out.join("\n")).toContain("not starting review");
    expect(out.join("\n")).not.toContain("Self-healing cycle");
  });

  test("a closed issue stops intake before any agent stage spends", async () => {
    const env = makePipelinePorts({ issueState: "closed" });
    const out: string[] = [];
    const res = await runPipelineCommand(
      mustParse(["start", "--issue", "9060", "--skip-gates", "--self-heal", "0"]),
      env.ports,
      (l) => out.push(l),
    );
    expect(res.ok && res.value.status === "failed").toBe(true);
    expect(env.getAgentCalls()).toBe(0);
    expect(out.join("\n")).toContain("issue #9060 is closed; not starting a pipeline");
  });

  test("supports dry-run, list, show, status, and abort", async () => {
    const env = makePipelinePorts();
    const lines: string[] = [];
    expect(
      (await runPipelineCommand(mustParse(["list"]), env.ports, (l) => lines.push(l))).ok,
    ).toBe(true);
    expect(
      (await runPipelineCommand(mustParse(["show", "standard"]), env.ports, (l) => lines.push(l)))
        .ok,
    ).toBe(true);
    expect(
      (
        await runPipelineCommand(mustParse(["start", "--goal", "X", "--dry-run"]), env.ports, (l) =>
          lines.push(l),
        )
      ).ok,
    ).toBe(true);

    await runPipelineCommand(mustParse(["start", "--goal", "Gated"]), env.ports, () => {});
    expect(
      (await runPipelineCommand(mustParse(["status"]), env.ports, (l) => lines.push(l))).ok,
    ).toBe(true);
    const ab = await runPipelineCommand(mustParse(["abort"]), env.ports, (l) => lines.push(l));
    expect(ab.ok && ab.value.status === "aborted").toBe(true);
  });
});
