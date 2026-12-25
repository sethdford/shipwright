/** A person has Claude propose work from the strategy, files it, and picks what gets built. */
import { FEATURES, type Feature, goodEngineer, issueFor, roleOf } from "./engineer";
import type { ModelCall, ModelTurn } from "./model-server";
import type { Rule } from "./rules";
import type { World } from "./world";

export const STRATEGY =
  "# Strategy\n\n## P1: Compare numbers\n\nPeople need to compare two numbers.\n";
const [IDEA] = FEATURES.filter((f) => f.name === "reaches") as [Feature];
const MADE_UP = "Rewrite the engine";

/** Proposes one sound idea and one about a file that does not exist; builds as usual. */
export function strategist(call: ModelCall): ModelTurn {
  if (roleOf(call.prompt) !== "strategy") return goodEngineer(call);
  const tokens = { input: 4000, output: 400 };
  if (call.results.length > 0) return { text: "Done.", tokens };
  const { title, body } = issueFor(IDEA);
  const sound = {
    ...{ title, problem: body, strategy: "P1: Compare numbers" },
    ...{ acceptance: [`${IDEA.name} gives the documented results`], files: [`${IDEA.file}.ts`] },
  };
  const proposals = [sound, { ...sound, title: MADE_UP, files: ["engine/core.ts"] }];
  return { form: { proposals }, tokens };
}

export async function fileFromStrategy(w: World): Promise<readonly string[]> {
  const strategic = async (...args: string[]) => {
    const child = w.shipwright("strategic", ...args);
    const [out, wrong] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code: await child.exited, said: out + wrong };
  };
  const filed = () => w.github.store.listIssues({ state: "all" });
  const shown = await strategic("run");
  if (shown.code !== 0 || filed().length > 0) return [`a mere look filed issues:\n${shown.said}`];
  const run = await strategic("run", "--file");
  const [issue, ...more] = filed();
  if (!issue || more.length > 0) return [`${filed().length} issues were filed:\n${run.said}`];
  if (issue.labels.join() !== "strategic") return [`it is labelled ${issue.labels.join()}`];
  const again = await strategic("run", "--file");
  if (again.code !== 1 || !again.said.includes("less than 4 hours ago"))
    return [`a second cycle was not refused:\n${again.said}`];
  const outcomes = await strategic("outcomes");
  if (!outcomes.said.includes("open: 1")) return [`the outcomes are wrong:\n${outcomes.said}`];
  if (w.github.store.listPulls("all").length > 0) return ["it was built before a person chose it"];
  w.github.store.addIssueLabel(issue.number, "shipwright");
  return [];
}

export const onlyTheSoundIdea: Rule = ({ issues }) =>
  issues.some((i) => i.number > 1) ? ["more than the sound idea was filed"] : [];
