/**
 * A run on a CI machine waits for a person, the machine is gone, and a new one goes on with it
 * (scripts/ci/waiting-run.sh, ADR-0057). Same parts as the factory run: only the model and GitHub are
 * stand-ins. `bun run factory:carry`
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import { FEATURES, goodEngineer, issueFor, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import { askedToApprove } from "./scenarios";
import { createWorld, SHIPWRIGHT, type World } from "./world";

const FLAGS = ["--no-github-label", "--skip-gates", "--ci"];
const KEEPER = join(SHIPWRIGHT, "scripts", "ci", "waiting-run.sh");

/** The run's $2 are gone in the build, so what has to survive is the change and its locked tests. */
function dearBuild(call: ModelCall): ModelTurn {
  const turn = goodEngineer(call);
  const dear = roleOf(call.prompt) === "second look" && "text" in turn;
  return dear ? { ...turn, tokens: { input: 600_000, output: 60_000 } } : turn;
}

async function output(proc: ReturnType<World["command"]>): Promise<string> {
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  console.log(`${out}${err}`.trimEnd());
  if (code !== 0) throw new Error(`exit code ${code}`);
  return out.trim();
}

/** A new CI machine: a fresh clone, and nothing left of the first run. */
async function newMachine(world: World): Promise<void> {
  rmSync(world.work, { recursive: true });
  rmSync(world.state, { recursive: true });
  await output(world.command(["git", "clone", "-q", world.git.path, world.work], world.root));
}

async function carry(world: World): Promise<string[]> {
  const feature = FEATURES.find((f) => f.name === "reaches");
  if (!feature) throw new Error("the feature is gone");
  world.github.store.createIssue({ ...issueFor(feature), labels: ["trivial"] });
  const kept = join(world.root, "kept");
  await output(world.shipwright("pipeline", "start", "--issue", "1", "--model", "opus", ...FLAGS));
  await output(world.command([KEEPER, "save", kept], world.work));
  await newMachine(world);
  const stage = await output(world.command([KEEPER, "restore", kept], world.work));
  await output(world.shipwright("pipeline", "approve", stage));
  const log = await output(world.shipwright("pipeline", "resume", "--model", "opus", ...FLAGS));
  const asked = askedToApprove(world);
  return [
    ...(stage === "review" ? [] : [`the run waited at ${stage}, not after its build`]),
    ...(stage === asked ? [] : [`the run waits at ${stage}, but the issue says ${asked}`]),
    ...(/Stage: (plan|spec_generation|build)/.test(log) ? ["finished stages ran again"] : []),
    ...(world.github.store.listPulls("all").some((p) => p.mergedAt)
      ? []
      : ["the change did not land"]),
  ];
}

const world = createWorld({ respond: dearBuild });
try {
  const problems = await carry(world);
  for (const p of problems) console.log(`✗ ${p}`);
  if (problems.length === 0) console.log("✓ a new machine finished the run that waited");
  process.exitCode = problems.length === 0 ? 0 : 1;
} finally {
  world.close(process.argv.includes("--keep"));
}
