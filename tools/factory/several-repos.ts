/** Two repositories of one owner, each with an issue #1, worked on at the same time. */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { until } from "./dashboard";
import { type Feature, issueFor } from "./engineer";
import { collect, readJournal } from "./evidence";
import { shipped } from "./rules";
import type { World } from "./world";

export const OTHER = "acme/web";
const WAIT_MS = 60_000;
const POOL = 3;

const isDone = (labels: readonly string[]): boolean =>
  labels.some((l) => l === "pipeline/complete" || l === "pipeline/failed");
const settled = ({ store }: World["github"]): boolean => {
  const issues = store.listIssues({ state: "all" });
  return issues.length > 0 && issues.every((i) => isDone(i.labels));
};
export const bothSettled = (w: World): boolean =>
  settled(w.github) && settled(w.seenIn(OTHER).github);

/** A person who writes down both folders for `fleet`. */
export function listInFleet(work: string, more: object = {}): void {
  const repos = [work, join(dirname(work), "web")].map((path) => ({ path }));
  const defaults = { watch_label: "shipwright" };
  const file = join(work, ".claude", "fleet-config.json");
  writeFileSync(file, JSON.stringify({ repos, defaults, ...more }));
}

/** The same with one number of workers for both. */
export function shareWorkers(work: string): void {
  const worker_pool = { enabled: true, total_workers: POOL, rebalance_interval_seconds: 1 };
  listInFleet(work, { worker_pool });
}

/** The most pipelines that ran at once, in `repo` or in all repositories. */
function mostAtOnce(w: World, repo?: string): number {
  let [now, most] = [0, 0];
  for (const { stream, type, data } of readJournal(w.state)) {
    // A run's own stream says the same once more.
    if (stream !== "daemon:events" || (repo && data.repo !== repo)) continue;
    if (type === "daemon.spawn") now += 1;
    if (type === "daemon.reap") now -= 1;
    most = Math.max(most, now);
  }
  return most;
}

/** The repository with two issues gets two of the three workers, and nobody gets a fourth. */
export const sharesWorkers =
  (feature: Feature) =>
  async (w: World, over: () => boolean): Promise<readonly string[]> => {
    const problems = await shipsInOther(feature)(w, over);
    const [here, all] = [mostAtOnce(w, "acme/calc"), mostAtOnce(w)];
    return [
      ...problems,
      ...(here === 2 ? [] : [`${here} issues of acme/calc were built at once, not 2`]),
      ...(all <= POOL ? [] : [`${all} pipelines ran at once with ${POOL} workers`]),
    ];
  };

/** When a daemon started the pipeline of issue #1, and when it ended, by repository. */
function timesOf(w: World, repo: string) {
  const mine = readJournal(w.state).filter((e) => e.data.repo === repo && e.data.issue === 1);
  const at = (type: string) => mine.find((e) => e.type === type)?.at ?? Number.NaN;
  return { start: at("daemon.spawn"), end: at("daemon.reap") };
}

/** The other repository gets an issue #1 too, and both have to be built side by side. */
export const shipsInOther =
  (feature: Feature) =>
  async (w: World, over: () => boolean): Promise<readonly string[]> => {
    const other = { ...w, ...w.seenIn(OTHER) };
    other.github.store.createIssue({ ...issueFor(feature), labels: ["shipwright"] });
    if (!(await until(() => timesOf(w, OTHER).start > 0, WAIT_MS))) {
      return [`nobody started issue #1 of ${OTHER}`];
    }
    while (!over()) await Bun.sleep(500);
    // The daemon labels the issue on GitHub first and writes down the end of its run after that.
    const written = () => ["acme/calc", OTHER].every((repo) => timesOf(w, repo).end > 0);
    if (!(await until(written, WAIT_MS))) return ["a daemon did not write down when its run ended"];
    const [here, there] = [timesOf(w, "acme/calc"), timesOf(w, OTHER)];
    const together = here.start < there.end && there.start < here.end;
    const status = await new Response(w.shipwright("status").stdout).text();
    const told = [`acme/calc#1`, `${OTHER}#1`].filter((name) => !status.includes(name));
    return [
      ...shipped(collect(other, new Map(), true)).map((problem) => `${OTHER}: ${problem}`),
      ...(together ? [] : ["one repository waited for the other"]),
      ...told.map((name) => `the status does not tell of ${name}`),
    ];
  };

/** A third repository has an issue too, but the settings leave it out. */
export const leavesOutTheRest =
  (feature: Feature) =>
  async (w: World, over: () => boolean): Promise<readonly string[]> => {
    const { store } = w.seenIn("acme/old").github;
    store.createIssue({ ...issueFor(feature), labels: ["shipwright"] });
    const problems = await shipsInOther(feature)(w, over);
    const clones = [
      ...new Bun.Glob("home/shipwright-worktrees/*/*/clone/.git/HEAD").scanSync({
        cwd: w.root,
        dot: true,
      }),
    ];
    return [
      ...problems,
      ...(store.getIssue(1)?.labels.join() === "shipwright" ? [] : ["it touched acme/old"]),
      ...(clones.length === 2 ? [] : [`it made ${clones.length} clones`]),
    ];
  };
