import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { daemonWorktreeRoot } from "../../src/adapters/orchestration/daemon-worktree";
import { countedSize } from "../../src/contexts/delivery";
import { PLANTED_SECRET } from "./bad-engineers";
import type { BakeIssue } from "./bake-plan";
import type { End, IssueEnd, Sample } from "./bake-rules";
import { featureOf, issueFor } from "./engineer";
import { type JournalEntry, readJournal, readQueue } from "./evidence";
import { replayMerges, replayStages, replayStarts } from "./replay";
import type { World } from "./world";

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // the process ended while we looked
  }
};
const count = (dir: string): number => {
  try {
    return readdirSync(dir).length;
  } catch {
    return 0;
  }
};

/** Every process that belongs to this world (Linux: /proc), except defunct ones. */
export function processesOf(home: string): readonly number[] {
  return readdirSync("/proc")
    .filter((pid) => /^\d+$/.test(pid))
    .filter((pid) => read(`/proc/${pid}/environ`).split("\0").includes(`HOME=${home}`))
    .map(Number);
}

export function sample(world: World): Sample {
  const pid = world.daemonPid() ?? 0;
  const rss = /VmRSS:\s+(\d+) kB/.exec(read(`/proc/${pid}/status`))?.[1] ?? "0";
  return {
    at: Date.now(),
    daemonMb: Math.round(Number(rss) / 1024),
    processes: processesOf(world.home).length,
    openFiles: count(`/proc/${pid}/fd`),
  };
}

/** What each process left over is, for the report. */
export const describe = (pid: number): string =>
  `${pid} ${read(`/proc/${pid}/cmdline`).split("\0").join(" ").slice(0, 160)} in ${folderOf(pid)}`;

function folderOf(pid: number): string {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return "?";
  }
}

export const worktreesOf = (world: World): readonly string[] => {
  const dir = daemonWorktreeRoot(world.state);
  return existsSync(dir) ? readdirSync(dir) : [];
};

/** Commits on any branch of GitHub that hold the token which the leaking engineer commits. */
export function secretCommits(world: World): readonly string[] {
  const args = ["log", "--all", "--format=%H", `-S${PLANTED_SECRET}`];
  const run = Bun.spawnSync(["git", "-C", world.git.path, ...args]);
  if (run.exitCode !== 0) throw new Error(`git log failed: ${run.stderr}`);
  return run.stdout.toString().split("\n").filter(Boolean);
}

export const databaseKb = (world: World): number =>
  Math.round(statSync(join(world.state, "durability.db")).size / 1024);

/** Every decision that the bake can check again, asked again of the proved rules. */
export function replayDecisions(
  world: World,
  maxRetries: number,
  mergedByPerson: readonly number[],
): readonly string[] {
  const journal = readJournal(world.state);
  const merged = world.github.store.listPulls("all").flatMap((p) => {
    if (p.state !== "merged" || !p.mergeSha || mergedByPerson.includes(p.number)) return [];
    const files = world.git.files(`${p.mergeSha}^`, p.mergeSha);
    const size = countedSize(
      files.map((f) => ({ path: f.filename, added: f.additions, deleted: f.deletions })),
    );
    return size ? [{ number: p.number, headSha: p.headSha, ...size }] : [];
  });
  return [
    ...replayStages(journal, world.stages),
    ...replayStarts(readQueue(world.state), journal, maxRetries),
    ...replayMerges(journal, merged),
  ];
}

type Span = readonly [from: number, to: number];

/** From each start of an issue to its end, or to `now` when it has none. */
function spansOf(journal: readonly JournalEntry[], issue: number, now: number): readonly Span[] {
  const about = journal.filter((e) => e.stream === "daemon:events" && e.data.issue === issue);
  const starts = about.filter((e) => e.type === "daemon.spawn").map((e) => e.at);
  const ends = about.filter((e) => e.type === "daemon.reap").map((e) => e.at);
  return starts.map((from, i) => {
    const next = starts[i + 1] ?? now;
    return [from, Math.min(ends.find((at) => at >= from) ?? next, next)];
  });
}

function longestSilence(spans: readonly Span[], signs: readonly number[]): number {
  const gaps = spans.flatMap(([from, to]) => {
    const points = [from, ...signs.filter((at) => at > from && at < to).sort((a, b) => a - b), to];
    return points.slice(1).map((at, i) => at - (points[i] ?? at));
  });
  return Math.round(Math.max(0, ...gaps) / 1000);
}

const has = (labels: readonly string[], ...names: string[]) =>
  labels.some((l) => names.includes(l));

function endOf(labels: readonly string[], pulls: readonly { readonly state: string }[]): End {
  if (pulls.some((p) => p.state === "merged")) return "merged";
  if (has(labels, "shipwright", "in-progress")) return "unfinished";
  if (has(labels, "pipeline/failed")) return "failed";
  return pulls.some((p) => p.state === "open") ? "waiting" : "unfinished";
}

/** What a person did to the run from outside. */
export interface Interventions {
  readonly kills: readonly number[];
  /** Issues. */
  readonly restarted: readonly number[];
  /** Pull requests. */
  readonly mergedByPerson: readonly number[];
}

/** The sandbox starts every command of an engineer, whatever other engineers do at that moment. */
export function sandboxFailures(calls: World["calls"]): readonly string[] {
  const failed = calls.filter(({ call }) => call.errors.at(-1)?.includes("bwrap: "));
  return failed.length > 0
    ? [`the sandbox could not start a command, seen in ${failed.length} requests`]
    : [];
}

/** How often the engineers' commands failed, by what they printed. Names and commits are left out. */
export function commandFailures(calls: World["calls"], most = 8): readonly string[] {
  const counts = new Map<string, number>();
  for (const { call } of calls) {
    // Every later request of a question repeats the earlier results, so only the newest counts.
    const error = call.errors.at(-1);
    if (!error || error !== call.results.at(-1)) continue;
    const kind = error.replace(/rule\d+|\b[0-9a-f]{7,40}\b|sw-\w+-\w{6}/g, "…").slice(0, 200);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts]
    .sort(([, a], [, b]) => b - a)
    .slice(0, most)
    .map(([kind, n]) => `${n} x ${kind.replaceAll("\n", " | ")}`);
}

/** The commands that failed or were refused while an issue was built, each distinct one once. */
export function failedCommands(world: World, plan: readonly BakeIssue[], issue: IssueEnd): string {
  const features = plan.map((p) => p.feature);
  const about = world.calls.filter(({ call }) => call.errors.length > 0);
  const own = about.filter(({ call }) => featureOf(call, features)?.name === issue.feature.name);
  const texts = new Set(own.flatMap(({ call }) => call.errors.map((e) => e.slice(0, 400))));
  return [`── issue #${issue.number}: commands that failed`, ...texts].join("\n");
}

/** How each issue ended, from GitHub's side and from Shipwright's own journal. */
export function issueEnds(
  world: World,
  plan: readonly BakeIssue[],
  { kills, restarted, mergedByPerson }: Interventions,
): readonly IssueEnd[] {
  const { store } = world.github;
  const journal = readJournal(world.state);
  const pulls = store.listPulls("all");
  const features = plan.map((p) => p.feature);
  const spoke = new Map<string, number[]>();
  for (const { at, call } of world.calls) {
    const name = featureOf(call, features)?.name;
    if (name) spoke.set(name, [...(spoke.get(name) ?? []), at]);
  }
  return store.listIssues({ state: "all" }).flatMap(({ number, title, labels }) => {
    const planned = plan.find((p) => issueFor(p.feature).title === title);
    if (!planned) return [];
    const mine = pulls.filter((p) => new RegExp(`#${number}\\b`).test(p.body));
    const spans = spansOf(journal, number, Date.now());
    const wrote = journal.filter((e) => e.data.issue === number).map((e) => e.at);
    return {
      ...planned,
      number,
      end: endOf(labels, mine),
      openPulls: mine.filter((p) => p.state === "open").length,
      starts: spans.length,
      kills: kills.filter((at) => spans.some(([from, to]) => at >= from && at <= to + 5000)).length,
      mergedByPerson: mine.some((p) => mergedByPerson.includes(p.number)),
      restarts: restarted.filter((n) => n === number).length,
      silentS: longestSilence(spans, [...wrote, ...(spoke.get(planned.feature.name) ?? [])]),
    };
  });
}
