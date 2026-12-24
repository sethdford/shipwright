import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts } from "../../../testing/fake-pipeline-ports";
import { createInMemoryDurability } from "../../../testing/in-memory-durability";
import type { PipelineState } from "../domain/pipeline-types";
import { explainSpentBudget, loopCostCap, withinRunBudget } from "./pipeline-run-budget";
import type { StageContext } from "./pipeline-stage-intake";

/** An applied route sets the budget: $5. */
const state = (over: Partial<PipelineState> = {}) =>
  ({
    ...{ runId: "run-1", issueNumber: "7", issueLabels: [], complexity: 5, costUsd: 0 },
    route: { tier: "s", attempts: 1, budgetUsd: 5 },
    ...over,
  }) as unknown as PipelineState;

async function world(noGithub = false) {
  const durability = createInMemoryDurability(() => 1_700_000_000_000);
  await durability.queue.enqueue({ pool: "p", runId: "run-1", dedupeKey: "k", payload: {} });
  const lease = await durability.queue.claim("p", "w", 60_000);
  if (!lease.ok || !lease.value) throw new Error("expected a lease");
  const comments: string[] = [];
  const emitted: string[] = [];
  const { ports } = makePipelinePorts({ durability });
  const githubWriter = {
    commentOnIssue: async (_f: unknown, _k: unknown, issue: number, body: string) => {
      comments.push(`#${issue} ${body}`);
      return ok("done");
    },
  };
  const ctx = {
    opts: { noGithub, agents: 1, model: "", effort: "", skipGates: true },
    fence: lease.value.fence,
    ports: { ...ports, durability, githubWriter },
    emit: (l: string) => emitted.push(l),
  } as unknown as StageContext;
  const approve = (stage: string) =>
    durability.signals.send({ runId: "run-1", name: `approve:${stage}`, payload: {} });
  return { ctx, approve, comments, emitted, durability };
}

test("a run goes on below its budget and waits once it is spent, over all its attempts", async () => {
  const { ctx } = await world();
  const under = state({ earlierCostUsd: 3, costUsd: 1.99 });
  expect(await withinRunBudget(under, "build", ctx)).toBe(under);
  expect(await withinRunBudget(state({ earlierCostUsd: 3, costUsd: 2 }), "build", ctx)).toBeNull();
});

test("stages without an agent never wait for it", async () => {
  const { ctx, comments } = await world();
  const over = state({ costUsd: 9 });
  for (const stage of ["test", "pr", "merge"] as const) {
    expect(await withinRunBudget(over, stage, ctx)).toBe(over);
    await explainSpentBudget(over, stage, ctx);
  }
  expect(comments).toEqual([]);
});

test("an approval adds the planned amount once, and outlives a restart", async () => {
  const { ctx, approve, durability } = await world();
  const over = state({ costUsd: 6 });
  await approve("review");
  expect(await withinRunBudget(over, "build", ctx)).toBeNull();
  const granted = await withinRunBudget(over, "review", ctx);
  expect(granted?.approvedBudgetUsd).toBe(11);
  const facts = await durability.journal.read("run-1");
  expect(facts.ok && facts.value.at(-1)?.data.approvedBudgetUsd).toBe(11);
  const later = { ...state({ costUsd: 11 }), approvedBudgetUsd: 11 };
  expect(await withinRunBudget(later, "review", ctx)).toBeNull();
});

test("the approval of a gated stage counts, but not for its next round", async () => {
  const { ctx } = await world();
  const granted = await withinRunBudget(
    state({ costUsd: 6, approvedStage: "build" }),
    "build",
    ctx,
  );
  expect(granted).toMatchObject({ approvedBudgetUsd: 11 });
  expect(granted?.approvedStage).toBeUndefined();
});

test("the issue says what was spent and how to go on", async () => {
  const { ctx, comments, emitted } = await world();
  await explainSpentBudget(state({ costUsd: 4 }), "review", ctx);
  expect(comments).toEqual([]);
  await explainSpentBudget(state({ costUsd: 6.5 }), "review", ctx);
  expect(comments.join()).toContain(
    "#7 **Waiting for a person.** This run has spent $6.50 of the $5.00",
  );
  expect(comments.join()).toContain("shipwright pipeline approve review");
  expect(emitted).toHaveLength(1);
  const local = await world(true);
  await explainSpentBudget(state({ costUsd: 6.5 }), "review", local.ctx);
  expect(local.comments).toEqual([]);
});

test("on a CI machine, which is gone later, the issue names the workflow to start", async () => {
  const { ctx, comments } = await world();
  const ci = { ...ctx, ports: { ...ctx.ports, ciRunId: "51" } };
  await explainSpentBudget(state({ costUsd: 6 }), "review", ci);
  expect(comments.join()).toContain(
    "`gh workflow run shipwright-pipeline.yml -f issue_number=7 -f approve_run=51`",
  );
  expect(comments.join()).not.toContain("where the run was started");
});

test("a build loop may spend only what is left of the run's budget (#9277)", async () => {
  const { ctx } = await world();
  expect(loopCostCap(state({ earlierCostUsd: 1, costUsd: 0.75 }), ctx)).toEqual({
    maxCostUsd: 3.25,
  });
  expect(loopCostCap({ ...state({ costUsd: 6 }), approvedBudgetUsd: 11 }, ctx)).toEqual({
    maxCostUsd: 5,
  });
  // Worker loops that run together share what is left.
  expect(loopCostCap(state({ costUsd: 2 }), ctx, 4)).toEqual({ maxCostUsd: 0.75 });
  expect(loopCostCap(state({ costUsd: 0 }), ctx, 3)).toEqual({ maxCostUsd: 1.66 });
  // A stage that starts with the budget spent can still finish one small round.
  expect(loopCostCap(state({ costUsd: 5 }), ctx)).toEqual({ maxCostUsd: 0.5 });
});
