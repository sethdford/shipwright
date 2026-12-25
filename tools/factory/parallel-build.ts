/** One issue whose subtasks are built side by side, by a person's `pipeline start --parallel`. */
import {
  acceptanceOf,
  buildSteps,
  FEATURES,
  type Feature,
  goodEngineer,
  issueFor,
  roleOf,
} from "./engineer";
import { brokenOnMain } from "./hidden-tests";
import type { ModelCall, ModelTurn } from "./model-server";
import type { Rule } from "./rules";
import type { World } from "./world";

const named = (name: string) => FEATURES.filter((f) => f.name === name);

/** Two that do not need each other, and one that calls the first. */
export const PARTS: readonly Feature[] = [
  ...named("reaches"),
  ...named("below"),
  {
    name: "points",
    file: "calc",
    code: "reaches(a, b) > 0 ? 2 : 0",
    cases: [
      ["7, 3", 2],
      ["1, 5", 0],
    ],
  },
];
const NEEDS: readonly (readonly number[])[] = [[], [], [0]];
const TOKENS = { input: 4000, output: 400 };

export const GOAL = {
  title: "Score numbers",
  body: PARTS.map((f) => issueFor(f).body).join("\n"),
};

function splitIt(call: ModelCall): ModelTurn {
  if (call.results.length > 0) return { text: "Done.", tokens: TOKENS };
  const subtasks = PARTS.map((f, i) => ({
    title: issueFor(f).title,
    description: issueFor(f).body,
    acceptance_criteria: [`${f.name} gives the documented results`],
    test_approach: "Unit tests",
    depends_on: NEEDS[i],
    estimated_hours: 1,
  }));
  const judged = { complexity_score: 60, estimated_hours: 3, should_decompose: true };
  const form = { ...judged, reasoning: "It needs three functions.", subtasks };
  return { form, tokens: TOKENS };
}

/** The part that a worker was given, or undefined for whoever sees the whole goal. */
const partOf = (prompt: string): Feature | undefined =>
  PARTS[Number(/Subtask (?:task|part)-(\d):/.exec(prompt)?.[1] ?? 0) - 1];

/** Builds the part it was given. With the whole goal, it only says that nothing is missing. */
export function workerEngineer(call: ModelCall): ModelTurn {
  const role = roleOf(call.prompt);
  const part = partOf(call.prompt);
  if (role === "split") return splitIt(call);
  if (role === "acceptance") return { text: acceptanceOf(PARTS), tokens: TOKENS };
  if (role === "build" && !part)
    return { text: "ALREADY_DONE: all three are there", tokens: TOKENS };
  if (role === "build" && part) {
    const next = buildSteps(part)[call.results.length];
    return next ? { bash: next, tokens: TOKENS } : { text: "LOOP_COMPLETE", tokens: TOKENS };
  }
  if (role !== "critic" || !part) return goodEngineer(call);
  // The tests of the whole goal still fail for a part, as the goal says.
  const results = call.results.map((r) => r.replace(/^\(fail\) AC-.*$/gm, ""));
  return goodEngineer({ ...call, results });
}

/**
 * A person files an issue, keeps its subtasks, and starts one pipeline that builds them. The change is
 * too big for the merge rule, so the person merges it.
 */
export async function buildInParallel(world: World): Promise<readonly string[]> {
  const issue = String(world.github.store.createIssue({ ...GOAL, labels: [] }).number);
  const run = async (...args: string[]) => {
    const child = world.shipwright(...args);
    const [code, out, wrong] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { ok: code === 0, said: `${args.join(" ")} ended with ${code}:\n${out}${wrong}` };
  };
  const kept = await run("decompose", "decompose", issue);
  if (!kept.ok) return [kept.said];
  const how = ["--parallel", "--pipeline", "autonomous", "--skip-gates"];
  const built = await run("pipeline", "start", "--issue", issue, ...how);
  if (!built.ok) return [built.said];
  const wanted = ["Building 3 subtasks in 2 waves", "3 of 3 subtasks landed"];
  const missing = wanted.filter((w) => !built.said.includes(w));
  if (missing.length > 0) return [`the run did not say "${missing.join('", "')}"`, built.said];
  const open = world.github.store.listPulls("open").map((p) => String(p.number));
  if (open.length !== 1) return [`${open.length} pull requests are open`, built.said];
  const merge = world.command(["gh", "pr", "merge", ...open, "--squash"], world.work);
  return (await merge.exited) === 0
    ? brokenOnMain(world, PARTS)
    : ["the pull request could not be merged"];
}

/** One pull request holds what all three workers made. */
export const shippedInOne: Rule = ({ issues, pulls }) => [
  ...(pulls.map((p) => p.state).join() === "merged" ? [] : ["it was not merged as one change"]),
  ...(issues[0]?.state === "closed" ? [] : ["the issue is still open"]),
];
