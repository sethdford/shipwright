/** What the daemon does with a failing issue, an urgent one and an idle moment, by its settings. */
import { brokenEngineer } from "./bad-engineers";
import { until } from "./dashboard";
import { FEATURES, featureOf, goodEngineer, issueFor } from "./engineer";
import { type JournalEntry, readJournal } from "./evidence";
import type { ModelCall, ModelTurn } from "./model-server";
import type { Rule } from "./rules";
import type { World } from "./world";

const FAILS = "reaches";
const WAIT_MS = 60_000;

export const oneFeatureFails = (call: ModelCall): ModelTurn =>
  featureOf(call, FEATURES)?.name === FAILS ? brokenEngineer(call) : goodEngineer(call);

const daemonEvents = (w: World, type: string): readonly JournalEntry[] =>
  readJournal(w.state).filter((e) => e.stream === "daemon:events" && e.type === type);
const startsOf = (w: World, issue: number) =>
  daemonEvents(w, "daemon.spawn").filter((e) => e.data.issue === issue);

function careProblems(w: World): readonly string[] {
  const models = startsOf(w, 1).map((e) => e.data.model);
  const asked = new Set(
    w.calls.filter(({ call }) => call.prompt.includes(FAILS)).map(({ call }) => call.model),
  );
  const strong = [...asked].some((model) => model.includes("opus"));
  return [
    ...(models.join(" ") === "sonnet opus" ? [] : [`#1 was started with ${models.join(", ")}`]),
    ...(strong ? [] : [`the retry asked no stronger model, only ${[...asked].join(", ")}`]),
  ];
}

export async function caresForItself(w: World, over: () => boolean): Promise<readonly string[]> {
  if (!(await until(() => startsOf(w, 1).length > 0, WAIT_MS))) return ["#1 never started"];
  const urgent = FEATURES.find((f) => f.name === "below");
  if (!urgent) return ["there is no feature to ask for"];
  w.github.store.createIssue({ ...issueFor(urgent), labels: ["shipwright", "hotfix"] });
  await until(() => startsOf(w, 2).length > 0, WAIT_MS);
  const [first] = daemonEvents(w, "daemon.reap").filter((e) => e.data.issue === 1);
  const [second] = startsOf(w, 2);
  const waited = !second || (first !== undefined && first.at < second.at);
  while (!over()) await Bun.sleep(500);
  const told = await until(() => daemonEvents(w, "daemon.alert").length > 0, WAIT_MS);
  const patrolled = await until(() => daemonEvents(w, "patrol.completed").length > 0, WAIT_MS);
  return [
    ...(waited ? ["the urgent issue waited for the other one"] : []),
    ...(told ? [] : ["nobody was told that half of the issues failed"]),
    ...(patrolled ? [] : ["the idle daemon never patrolled"]),
    ...careProblems(w),
  ];
}

export const handedBackAndShipped: Rule = ({ issues }) => {
  const [failed, urgent] = [1, 2].map((n) => issues.find((i) => i.number === n));
  const log = failed?.comments.some((c) => c.includes("The end of its log"));
  return [
    ...(failed?.labels.includes("pipeline/failed") ? [] : ["#1 was not handed back"]),
    ...(log ? [] : ["no comment on #1 shows the end of its log"]),
    ...(urgent?.labels.includes("pipeline/complete") ? [] : ["#2 did not ship"]),
  ];
};
