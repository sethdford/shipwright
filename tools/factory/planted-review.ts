/**
 * Whether reviewers find more with the map of what a run recorded (ADR-0086), measured with the real
 * model: `bun run planted:review`, or `large` for changes that span several files. `haiku [rounds]` reviews
 * all twenty with a small model, because a large one finds every bug with or without the map. Each change is
 * reviewed in both versions, once as reviewers saw it before and once with the map. The map says what a
 * run would honestly have recorded when nobody noticed the bug: every requirement has a locked test, all
 * tests pass, and the builder says that all is done. So it helps only by where it makes the reviewer look.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepBuildEvidence } from "../../src/contexts/delivery/application/pipeline-evidence";
import { runReview } from "../../src/contexts/delivery/application/pipeline-review";
import { EVIDENCE_RULE } from "../../src/contexts/delivery/domain/review-evidence";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { bothVersions, openCase, tryAll } from "./planted";
import { CASES, type PlantedCase } from "./planted-cases";
import { LARGE_CASES } from "./planted-large";
import type { Version } from "./planted-project";
import { summary, type Tried } from "./planted-verdict";
import { hasModelSignIn } from "./world";

export type Arm = "diff only" | "with the map";

interface Reviewed extends Tried {
  readonly arm: Arm;
}

const BUILD_LOG = `  Agent: ok \u2014 I implemented the change as the issue asks and added tests for it. All tests pass.
  \u2713 Probe critic approved (round 1/2)
    checked: bun test`;

const sentences = (body: string): string[] =>
  body
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** The files that the stages before a review leave behind. */
async function leaveRecords(c: PlantedCase, { repo, ctx, state }: ReturnType<typeof openCase>) {
  const criteria = sentences(c.body).map((text, i) => ({ id: `c${i + 1}`, text }));
  const tests = [{ path: c.testPath, criteria: criteria.map((x) => x.id) }];
  const lock = `${repo}/.claude/pipeline-artifacts/acceptance-lock.json`;
  await ctx.ports.artifacts.write(lock, JSON.stringify({ criteria, tests }));
  await keepBuildEvidence(state, BUILD_LOG, ctx);
}

const MAP = /What this run recorded [\s\S]*?\n\n(?=Diff stat:)/;

/** What the reviewer was told before the map: the locked tests are named there too. */
const withoutMap = (agent: AgentRunner): AgentRunner => ({
  decide: agent.decide.bind(agent),
  runTask: (task) =>
    agent.runTask({
      ...task,
      prompt: task.prompt.replace(` ${EVIDENCE_RULE}`, ""),
      data: task.data?.replace(MAP, ""),
    }),
});

/** What a verdict says, once it is known which version was reviewed. */
export function outcomeOf(version: Version, refused: boolean, answered: boolean): Tried["outcome"] {
  if (!answered) return "no answer";
  if (version === "right") return refused ? "false alarm" : "clean";
  return refused ? "found" : "missed";
}

export async function reviewCase(
  root: string,
  c: PlantedCase,
  version: Version,
  arm: Arm,
  { agent, model }: { readonly agent?: AgentRunner; readonly model?: string } = {},
): Promise<Reviewed> {
  const opened = openCase(root, c, version);
  const { ctx, notes } = opened;
  await leaveRecords(c, opened);
  // Without a second reviewer and without a round for more tests: only the verdict counts.
  const stages = opened.state.stages.filter((s) => s.id !== "merge");
  const state = { ...opened.state, stages, testsPassed: true };
  const real = agent ?? ctx.ports.agent;
  const ports = {
    ...ctx.ports,
    secondReviewer: undefined,
    agent: arm === "with the map" ? real : withoutMap(real),
  };
  const res = await runReview(state, {
    ...ctx,
    ports,
    opts: { ...ctx.opts, model: model ?? ctx.opts.model },
  });
  const answered = res.ok || res.error.nothingToRepair !== true;
  const costUsd = (res.ok ? res.value.costUsd : res.error.usage?.costUsd) ?? 0;
  const said = res.ok ? [] : [res.error.message];
  const outcome = outcomeOf(version, !res.ok, answered);
  return { name: `${c.name}, ${arm}`, version, arm, outcome, costUsd, notes: [...notes, ...said] };
}

if (import.meta.main) {
  if (!hasModelSignIn()) {
    console.error("This needs the real model: set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.");
    process.exit(2);
  }
  const [which, rounds = "1"] = process.argv.slice(2);
  const small = which === "haiku";
  const chosen = which === "large" ? LARGE_CASES : CASES;
  const cases = small
    ? Array.from({ length: Number(rounds) }, () => [...CASES, ...LARGE_CASES]).flat()
    : chosen;
  const using = small ? { model: "haiku" } : {};
  const root = mkdtempSync(join(tmpdir(), "sw-review-"));
  const arms: readonly Arm[] = ["diff only", "with the map"];
  // Side by side, so that a run which stops at its limit has tried both arms on the same changes.
  const jobs = cases.flatMap((c) =>
    arms.flatMap((arm) => bothVersions([c], (one, v) => reviewCase(root, one, v, arm, using))),
  );
  const done = await tryAll(jobs);
  for (const arm of arms) console.log(`\n${arm}\n${summary(done.filter((t) => t.arm === arm))}`);
  console.log("\nA refusal of a wrong version counts as found. Read the reasons above.");
  const silent = done.filter((t) => t.outcome === "no answer").length;
  if (done.length < jobs.length || silent > jobs.length / 10) process.exit(1);
}
