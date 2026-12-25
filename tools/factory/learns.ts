/** What the daemon learns from its own runs, without a person who runs a command for it. */

import { brokenEngineer } from "./bad-engineers";
import { until } from "./dashboard";
import { FEATURES, featureOf, goodEngineer, issueFor } from "./engineer";
import { readJournal } from "./evidence";
import type { ModelCall, ModelTurn } from "./model-server";
import type { World } from "./world";

const WAIT_MS = 90_000;
/** Fewer runs would say nothing yet, so the daemon would go on as before. */
const names = ["multiply", "subtract", "reaches", "below", "above"];
export const LEARN_FROM = names.flatMap((name) => FEATURES.filter((f) => f.name === name));
const WORKS = ["reaches", "below"];

/** Two issues work: after three failures in a row the daemon would pause for a person. */
export const mostlyFails = (call: ModelCall): ModelTurn =>
  WORKS.includes(featureOf(call, FEATURES)?.name ?? "") ? goodEngineer(call) : brokenEngineer(call);

/** The template with which each start of an issue was made, by issue. */
function templates(w: World): ReadonlyMap<number, string> {
  const starts = readJournal(w.state).filter(
    (e) => e.stream === "daemon:events" && e.type === "daemon.spawn",
  );
  return new Map(starts.map((e) => [Number(e.data.issue), String(e.data.template)]));
}
const endedRuns = (w: World): number =>
  readJournal(w.state).filter((e) => e.stream === "daemon:events" && e.type === "daemon.reap")
    .length;

const said = async (w: World, ...args: string[]): Promise<string> =>
  new Response(w.shipwright(...args).stdout).text();

/** After five runs of which three failed, a new issue has to get the template with more checks. */
export async function learnsFromRuns(w: World): Promise<readonly string[]> {
  if (!(await until(() => endedRuns(w) === LEARN_FROM.length, 2 * WAIT_MS))) {
    return [`only ${endedRuns(w)} runs ended`];
  }
  const [again] = FEATURES;
  if (!again) return ["there is no feature to ask for"];
  const { number } = w.github.store.createIssue({ ...issueFor(again), labels: ["shipwright"] });
  await until(() => templates(w).has(number), WAIT_MS);
  const used = templates(w);
  const before = new Set(LEARN_FROM.map((_, i) => used.get(i + 1)));
  const metrics = JSON.parse(await said(w, "daemon", "metrics", "--json"));
  const timed = (metrics.stage_timings ?? []).map((t: { stage: string }) => t.stage);
  const log = await said(w, "daemon", "logs");
  return [
    ...([...before].join() === "autonomous" ? [] : [`it began with ${[...before].join(", ")}`]),
    ...(used.get(number) === "full" ? [] : [`#${number} got the template ${used.get(number)}`]),
    ...(timed.includes("plan") ? [] : ["the metrics do not say how long a stage takes"]),
    ...(log.includes("[daemon.reap]") ? [] : ["the daemon's log does not tell of its runs"]),
  ];
}

export const learned = (w: World): boolean => templates(w).size > LEARN_FROM.length;
