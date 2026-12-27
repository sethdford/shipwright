import { expect, test } from "bun:test";
import { ok } from "../../../shared/kernel/result";
import { makePipelinePorts, TEMPLATE } from "../../../testing/fake-pipeline-ports";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { runPipelineCommand } from "./pipeline";

const NOTHING = '```json\n{"tests":[]}\n```';

interface Given {
  readonly adversarial?: boolean;
  /** The attacker's answers, one after the other; the last one repeats. */
  readonly answers?: readonly string[];
  readonly verdict?: string;
  /** The branch gets another commit after the review. */
  readonly moves?: boolean;
  readonly labels?: string;
}

async function run(given: Given = {}) {
  const config = { adversarial: given.adversarial ?? true, max_cycles: 1 };
  const review = { id: "review" as const, enabled: true, gate: "auto" as const, config: {} };
  const attack = { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config };
  const before = TEMPLATE.stages.filter((s) => ["intake", "build", "test"].includes(s.id));
  const stages = [...before, review, attack];
  const { ports } = makePipelinePorts({ template: { ...TEMPLATE, stages } });
  const args = ["start", "--goal", "Add JWT", "--test-cmd", "bun test", "--self-heal", "0"];
  const parsed = parsePipelineArgs([...args, ...(given.labels ? ["--labels", given.labels] : [])]);
  if (!parsed.ok) throw new Error(parsed.error);
  const order: string[] = [];
  let asked = 0;
  const usage = { costUsd: 0.1, inputTokens: 1, outputTokens: 1, durationMs: 1 };
  const lines: string[] = [];
  const answers = given.answers ?? [NOTHING];
  const ended = await runPipelineCommand(
    parsed.value,
    {
      ...ports,
      git: {
        ...ports.git,
        diffText: async () => "diff --git a/a.ts b/a.ts\n+ok",
        headSha: async (dir) =>
          given.moves && order.includes("review ends") && !order.includes("moved")
            ? ok("f".repeat(40))
            : ports.git.headSha(dir),
      },
      agent: {
        ...ports.agent,
        runTask: async (req) => {
          const attacker = req.prompt.includes("adversarial tester");
          if (!attacker && !req.prompt.includes("code reviewer")) return ports.agent.runTask(req);
          const who = attacker ? "attack" : "review";
          order.push(`${who} starts`);
          await Bun.sleep(attacker ? 1 : 5);
          order.push(`${who} ends`);
          const summary = attacker
            ? (answers[Math.min(asked++, answers.length - 1)] ?? "")
            : (given.verdict ?? "VERDICT: APPROVE");
          return ok({ summary, usage, turns: 1, sessionId: "a" });
        },
      },
    },
    (l) => {
      lines.push(l);
    },
  );
  return { exitCode: ended.ok ? ended.value.exitCode : -1, order, log: lines.join("\n") };
}

const BESIDE = ["review ends", "attack starts", "attack ends", "review starts"];

test("the attacker reads the change beside the reviewer, and its answer counts once", async () => {
  const r = await run();
  expect(r.exitCode).toBe(0);
  expect(r.order.toSorted()).toEqual(BESIDE.toSorted());
  expect(r.order.indexOf("attack starts")).toBeLessThan(r.order.indexOf("review ends"));
  expect(r.log).toContain("The change holds");
});

test("an answer about another commit does not count: the round asks again", async () => {
  const r = await run({ moves: true });
  expect(r.order.filter((o) => o === "attack starts")).toHaveLength(2);
  expect(r.order.at(-1)).toBe("attack ends");
});

test("without a usable answer the round asks in its own time", async () => {
  const r = await run({ answers: ["I am not sure", NOTHING] });
  expect(r.order.filter((o) => o === "attack starts")).toHaveLength(2);
  expect(r.log).toContain("The change holds");
});

test("nobody is asked early when no round will come", async () => {
  for (const given of [{ adversarial: false }, { labels: "hotfix" }]) {
    expect((await run(given)).order).not.toContain("attack starts");
  }
});

test("a review that refuses the change still fails the run", async () => {
  const r = await run({ verdict: "VERDICT: REQUEST_CHANGES\n[Blocking] it is wrong" });
  expect(r.exitCode).toBe(1);
  expect(r.order).toContain("attack ends");
});
