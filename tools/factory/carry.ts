/**
 * A run on a CI machine waits for a person (ADR-0057), or fails with its pull request open (ADR-0089). The
 * machine is gone, and a new one goes on with it (scripts/ci/waiting-run.sh). Same parts as the factory run: only the model and GitHub are
 * stand-ins. `bun run factory:carry`
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { forgetfulEngineer, wantsThreeHeaders } from "./bad-engineers";
import { FEATURES, goodEngineer, issueFor, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import { askedToApprove } from "./scenarios";
import { createWorld, SHIPWRIGHT, type World } from "./world";

const FLAGS = ["--no-github-label", "--skip-gates", "--ci"];
const KEEPER = join(SHIPWRIGHT, "scripts", "ci", "waiting-run.sh");

/**
 * The run's $2 are gone after the build, so what has to survive is the change and its locked tests. The second
 * reader of the tests, who works beside the plan, leaves it so little that the builder spends the rest.
 */
const DEAR: Readonly<Record<string, { readonly input: number; readonly output: number }>> = {
  "second look": { input: 325_000, output: 20_000 },
  build: { input: 55_000, output: 4_000 },
};

function dearBuild(call: ModelCall): ModelTurn {
  const turn = goodEngineer(call);
  const tokens = DEAR[roleOf(call.prompt)];
  return tokens && "text" in turn ? { ...turn, tokens } : turn;
}

/** What a command printed; it must end with `expected`. */
async function output(proc: ReturnType<World["command"]>, expected = 0): Promise<string> {
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  console.log(`${out}${err}`.trimEnd());
  if (code !== expected) throw new Error(`exit code ${code}`);
  return out.trim();
}

/** A new CI machine: a fresh clone, and nothing left of the first run. */
async function newMachine(world: World): Promise<void> {
  rmSync(world.work, { recursive: true });
  rmSync(world.state, { recursive: true });
  await output(world.command(["git", "clone", "-q", world.git.path, world.work], world.root));
}

/** The first machine: runs the issue, keeps the run, and ends with `expected`. */
async function firstMachine(world: World, expected: number): Promise<string> {
  const feature = FEATURES.find((f) => f.name === "reaches");
  if (!feature) throw new Error("the feature is gone");
  world.github.store.createIssue({ ...issueFor(feature), labels: ["trivial"] });
  const kept = join(world.root, "kept");
  const start = world.shipwright("pipeline", "start", "--issue", "1", "--model", "opus", ...FLAGS);
  await output(start, expected);
  await output(world.command([KEEPER, "save", kept], world.work));
  await newMachine(world);
  return kept;
}

const landed = (world: World): string[] =>
  world.github.store.listPulls("all").some((p) => p.mergedAt) ? [] : ["the change did not land"];

async function goOnAfterApproval(world: World): Promise<string[]> {
  const kept = await firstMachine(world, 0);
  const stage = await output(world.command([KEEPER, "restore", kept], world.work));
  await output(world.shipwright("pipeline", "approve", stage));
  const log = await output(world.shipwright("pipeline", "resume", "--model", "opus", ...FLAGS));
  const asked = askedToApprove(world);
  return [
    ...(stage === "review" ? [] : [`the run waited at ${stage}, not after its build`]),
    ...(stage === asked ? [] : [`the run waits at ${stage}, but the issue says ${asked}`]),
    ...(/Stage: (plan|spec_generation|build)/.test(log) ? ["finished stages ran again"] : []),
    ...landed(world),
  ];
}

/** Two fixes are not enough, so the steward gives up. The retry repairs the same pull request. */
async function goOnAfterFailure(world: World): Promise<string[]> {
  const kept = await firstMachine(world, 1);
  const stage = await output(world.command([KEEPER, "restore", kept, "failed"], world.work));
  const log = await output(world.shipwright("pipeline", "resume", "--model", "opus", ...FLAGS));
  const pulls = world.github.store.listPulls("all").length;
  return [
    ...(stage === "steward" ? [] : [`the run stopped at ${stage}, not at the steward`]),
    ...(/Stage: (plan|spec_generation|build|pr)\b/.test(log) ? ["finished stages ran again"] : []),
    ...(pulls === 1 ? [] : [`there are ${pulls} pull requests`]),
    ...landed(world),
  ];
}

const STORIES = [
  {
    shows: "a new machine finished the run that waited",
    options: { respond: dearBuild },
    play: goOnAfterApproval,
  },
  {
    shows: "a new machine finished the run that failed after its pull request",
    options: { respond: forgetfulEngineer, ci: wantsThreeHeaders },
    play: goOnAfterFailure,
  },
];

async function tell({ shows, options, play }: (typeof STORIES)[number]): Promise<boolean> {
  const world = createWorld(options);
  try {
    const problems = await play(world);
    for (const p of problems) console.log(`✗ ${p}`);
    if (problems.length === 0) console.log(`✓ ${shows}`);
    return problems.length === 0;
  } finally {
    world.close(process.argv.includes("--keep"));
  }
}

const told = await Promise.all(STORIES.map(tell));
process.exitCode = told.every(Boolean) ? 0 : 1;
