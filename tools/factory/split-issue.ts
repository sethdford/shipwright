import { FEATURES, type Feature, goodEngineer, issueFor, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import type { Rule } from "./rules";
import type { World } from "./world";

/** What one big issue asks for: each part is one small pull request. */
export const PARTS: readonly Feature[] = ["reaches", "below"].flatMap((name) =>
  FEATURES.filter((f) => f.name === name),
);
const BIG_ISSUE = 1;

/** Splits the big issue into its parts, the second waiting for the first; builds as usual. */
export function planningEngineer(call: ModelCall): ModelTurn {
  if (roleOf(call.prompt) !== "split") return goodEngineer(call);
  const tokens = { input: 4000, output: 400 };
  if (call.results.length > 0) return { text: "Done.", tokens };
  const subtasks = PARTS.map((f, i) => ({
    title: issueFor(f).title,
    description: issueFor(f).body,
    acceptance_criteria: [`${f.name} gives the documented results`],
    test_approach: "Unit tests",
    depends_on: i === 0 ? [] : [i - 1],
    estimated_hours: 1,
  }));
  const judged = { complexity_score: 60, estimated_hours: 2, should_decompose: true };
  return { form: { ...judged, reasoning: "It needs two functions.", subtasks }, tokens };
}

/** A person files a big issue, allows the split, and has `advance` run every few seconds. */
export async function splitBigIssue(world: World, until: () => boolean): Promise<string[]> {
  world.github.store.createIssue({
    title: "Compare numbers",
    body: "The calculator needs two ways to compare numbers.",
    labels: ["split:ok"],
  });
  const said: string[] = [];
  const run = async (...args: string[]) => {
    const child = world.shipwright("decompose", ...args);
    const [code, out, wrong] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    if (code !== 0) said.push(`decompose ${args.join(" ")} ended with ${code}: ${out}${wrong}`);
  };
  await run("split", String(BIG_ISSUE));
  while (said.length === 0 && !until()) {
    await run("advance");
    await Bun.sleep(1000);
  }
  return said;
}

export const bigIssueClosed = (w: World): boolean =>
  w.github.store.getIssue(BIG_ISSUE)?.state === "closed";

/** Every part was merged as its own pull request, in order, and then the big issue was closed. */
export const shippedInPieces: Rule = ({ issues, pulls, spawns }) => {
  const pieces = issues.filter((i) => i.number !== BIG_ISSUE);
  const merged = pulls.filter((p) => p.state === "merged").length;
  const order = spawns.map((s) => s.issue);
  const wanted = [...order].sort((a, b) => a - b);
  const parent = issues.find((i) => i.number === BIG_ISSUE);
  const told = parent?.comments.some((c) => c.includes(`All ${PARTS.length} pieces are done`));
  return [
    ...(pieces.length === PARTS.length ? [] : [`${pieces.length} pieces were filed`]),
    ...(merged === PARTS.length ? [] : [`${merged} of ${PARTS.length} pieces were merged`]),
    ...(order.join() === wanted.join() ? [] : [`the pieces ran in the order ${order.join()}`]),
    ...(order.includes(BIG_ISSUE) ? ["the big issue itself was built"] : []),
    ...(parent?.state === "closed" && told ? [] : ["the big issue was not closed with a summary"]),
    ...pieces
      .filter((p) => p.state !== "closed")
      .map((p) => `piece #${p.number} is still ${p.state}`),
  ];
};
