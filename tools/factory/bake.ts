#!/usr/bin/env bun
/**
 * Baking: the factory run for hours, on many issues, with things going wrong on purpose.
 *   bun run bake [--issues 200] [--minutes 110] [--seed N] [--keep]
 *   bun run bake --fill 290 [--minutes 330]   new issues for 290 minutes, however many that are
 * The same seed gives the same issues and faults; the order in which they meet can still differ.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { personClears } from "./bake-person";
import { bakeIssues, bakeModel, flakyGithub, randomFrom } from "./bake-plan";
import {
  brokenPromises,
  databaseGrowth,
  type IssueEnd,
  leaks,
  leftBehind,
  type Sample,
} from "./bake-rules";
import {
  commandFailures,
  databaseKb,
  describe,
  failedCommands,
  issueEnds,
  processesOf,
  replayDecisions,
  sample,
  sandboxFailures,
  secretCommits,
  worktreesOf,
} from "./bake-watch";
import { issueFor } from "./engineer";
import { collect, livePipelines, watchPipelines } from "./evidence";
import { brokenOnMain } from "./hidden-tests";
import { alwaysTrue } from "./rules";
import { createWorld, type World } from "./world";

const MOST_ISSUES = 2000;
const PARALLEL = 3;
const MAX_RETRIES = 1;
/** Issues that are labeled at one time: the queue is never empty and never long. */
const QUEUE = 6;
const GITHUB_REFUSES = 0.01;
const SAMPLE_MS = 10_000;
const TICK_MS = 500;
const STOP_MS = 60_000;
/** The daemon needs a moment to see that a person merged something, and to finish that issue. */
const PERSON_MS = 20_000;
const LOG_CHARS = 20_000;

const { values: flags } = parseArgs({
  options: {
    issues: { type: "string", default: "200" },
    minutes: { type: "string", default: "110" },
    fill: { type: "string" },
    seed: { type: "string", default: String(Math.floor(Date.now() / 86_400_000)) },
    keep: { type: "boolean", default: false },
  },
});
const whole = (name: "issues" | "minutes" | "seed" | "fill"): number => {
  const value = Number(flags[name]);
  if (Number.isInteger(value) && value > 0) return value;
  console.error(`--${name} needs a whole number above 0, not "${flags[name]}"`);
  process.exit(2);
};
const [minutes, seed] = [whole("minutes"), whole("seed")];
/** With --fill the time ends the bake, so there are more issues than it can ever start. */
const fillMs = flags.fill === undefined ? Number.POSITIVE_INFINITY : whole("fill") * 60_000;
const count = flags.fill === undefined ? whole("issues") : MOST_ISSUES;

const say = (text: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${text}`);

async function until(holds: () => boolean, deadline: number): Promise<boolean> {
  while (Date.now() < deadline && !holds()) await Bun.sleep(TICK_MS);
  return holds();
}

function start(world: World) {
  const daemon = world.shipwright("daemon", "start");
  for (const stream of [daemon.stdout, daemon.stderr]) void new Response(stream).text();
  return daemon;
}

/** The daemon stops taking issues after five failures in a row, until a person looks. */
const pauseFlag = (world: World) => join(world.state, "daemon-pause.flag");

const active = (world: World): number =>
  world.github.store
    .listIssues({ state: "open" })
    .filter((i) => i.labels.some((l) => l === "shipwright" || l === "in-progress")).length;

/** A merge closes the issue a moment before its pipeline ends. */
const busy = (world: World): boolean => active(world) > 0 || livePipelines(world.home).length > 0;

/** Feeds the daemon until every issue ended or the time is up. Kills it now and then. */
async function bake(world: World) {
  const plan = bakeIssues(count, seed);
  const started = Date.now();
  const deadline = started + minutes * 60_000;
  const full = () => fed >= plan.length || Date.now() - started >= fillMs;
  /** From 0 to 1, by issues or by time, whichever is further. */
  const progress = () => Math.max(fed / plan.length, (Date.now() - started) / fillMs);
  const random = randomFrom(seed + 1);
  // Two to four kills, all in the first half: the second half shows whether one daemon stays level.
  const killAt = Array.from({ length: 2 + Math.floor(random() * 3) }, () => random() / 2).sort(
    (x, y) => x - y,
  );
  const kills: number[] = [];
  const samples: Sample[] = [];
  const problems: string[] = [];
  let daemon = start(world);
  let fed = 0;
  let pauses = 0;
  let sampled = Date.now();
  let cleared = 0;
  const restarted: number[] = [];
  const mergedByPerson: number[] = [];
  const settling = () => Date.now() - cleared < PERSON_MS;
  while (Date.now() < deadline && (!full() || busy(world) || settling())) {
    const next = full() ? undefined : plan[fed];
    if (next && active(world) < QUEUE) {
      world.github.store.createIssue({ ...issueFor(next.feature), labels: ["shipwright"] });
      fed += 1;
      if (fed % 10 === 0) say(`${fed} issues labeled`);
    }
    // A daemon that was just started has not written its own process id yet.
    const pid = world.daemonPid() ?? 0;
    const due = progress() >= (killAt[0] ?? Number.POSITIVE_INFINITY);
    if (due && processesOf(world.home).includes(pid) && livePipelines(world.home).length > 0) {
      killAt.shift();
      say("the daemon is killed");
      kills.push(Date.now());
      process.kill(pid, "SIGKILL");
      await daemon.exited;
      daemon = start(world);
    }
    if (daemon.exitCode !== null) {
      problems.push(`the daemon ended by itself with exit code ${daemon.exitCode}`);
      daemon = start(world);
    }
    if (existsSync(pauseFlag(world))) {
      say("the daemon paused itself after failures in a row; a person resumes it");
      pauses += 1;
      await world.shipwright("resume").exited;
    }
    const acts = await personClears(world);
    if (acts) {
      const { merged, closed } = acts;
      say(
        `the daemon waited for reviews: a person merged ${merged.length}, closed ${closed.length} of failed issues, let ${acts.restarted.length} start over`,
      );
      restarted.push(...acts.restarted);
      mergedByPerson.push(...merged);
      cleared = Date.now();
    }
    if (Date.now() - sampled >= SAMPLE_MS) {
      samples.push(sample(world));
      sampled = Date.now();
    }
    await Bun.sleep(TICK_MS);
  }
  if (!full() || busy(world)) {
    problems.push(`not finished after ${minutes} minutes: ${fed} issues were started`);
    const status = world.shipwright("daemon", "status");
    console.log(await new Response(status.stdout).text());
  }
  await world.shipwright("daemon", "stop").exited;
  const stopped = await until(() => daemon.exitCode !== null, Date.now() + STOP_MS);
  if (!stopped) daemon.kill("SIGKILL");
  await until(() => processesOf(world.home).length === 0, Date.now() + STOP_MS);
  return {
    ...{ plan: plan.slice(0, fed), kills, restarted, mergedByPerson },
    ...{ pauses, samples, problems, stopped },
  };
}

type BakeRun = Awaited<ReturnType<typeof bake>>;

/** A table of what each kind of issue came to. */
function report(ends: readonly IssueEnd[], run: BakeRun, databaseMb: number): void {
  const { samples, kills, pauses } = run;
  const rows = new Map<string, number>();
  for (const { fate, end } of ends) {
    rows.set(`${fate}: ${end}`, (rows.get(`${fate}: ${end}`) ?? 0) + 1);
  }
  for (const [row, n] of [...rows].sort()) console.log(`  ${row} ${n}`);
  const top = (key: "daemonMb" | "processes" | "openFiles") =>
    Math.max(0, ...samples.map((s) => s[key]));
  console.log(
    `  daemon killed ${kills.length} times, paused itself ${pauses} times; at most ${top("daemonMb")} MB, ${top("processes")} processes, ${top("openFiles")} open files, a database of ${databaseMb} MB`,
  );
}

const world = createWorld({
  respond: bakeModel(bakeIssues(count, seed)),
  githubFault: flakyGithub(GITHUB_REFUSES, seed + 2),
  daemon: { max_parallel: PARALLEL, max_retries: MAX_RETRIES },
});
const size = flags.fill === undefined ? `${count} issues` : `new issues for ${flags.fill} minutes`;
say(`baking ${size}, at most ${minutes} minutes, seed ${seed}`);
const watch = watchPipelines(world.home);
const run = await bake(world);
watch.stop();
const left = processesOf(world.home);
const evidence = collect(world, watch.most, run.stopped);
const ends = issueEnds(world, run.plan, run);
const grown = leaks(run.samples);
// Starts are counted per issue below, where a kill allows one more.
const rules = alwaysTrue({ maxStarts: null, parallel: PARALLEL });
const kb = databaseKb(world);
const broken = ends.filter((e) => brokenPromises(e, MAX_RETRIES).length > 0).slice(0, 5);
const mergedFeatures = ends.filter((e) => e.end === "merged").map((e) => e.feature);
const problems = [
  ...run.problems,
  ...replayDecisions(world, MAX_RETRIES, run.mergedByPerson),
  ...brokenOnMain(world, mergedFeatures),
  ...databaseGrowth(kb, ends.length),
  ...rules.flatMap((rule) => rule(evidence)),
  ...ends.flatMap((issue) => brokenPromises(issue, MAX_RETRIES)),
  ...(grown ?? []),
  ...sandboxFailures(world.calls),
  ...leftBehind({
    processes: left.length,
    worktrees: worktreesOf(world).length,
    waiting: ends.filter((e) => e.end === "waiting").length,
    inProgress: ends.filter((e) => e.end === "unfinished").length,
    secretCommits: secretCommits(world),
  }),
];
report(ends, run, Math.round(kb / 1024));
if (!grown) console.log("  too short to tell whether anything grows");
for (const line of commandFailures(world.calls)) console.log(`  command failed ${line}`);
for (const pid of left) console.log(`  left: ${describe(pid)}`);
for (const problem of problems) console.log(`✗ ${problem}`);
if (problems.length > 0) {
  const logs = world.logs(broken.length > 0 ? broken.map((e) => e.number) : undefined);
  console.log(logs.slice(-LOG_CHARS * Math.max(1, broken.length)));
  for (const issue of broken) console.log(failedCommands(world, run.plan, issue));
}
console.log(
  problems.length === 0
    ? "✓ no rule broke"
    : `✗ ${problems.length} problems. Again: bun run bake --issues ${ends.length} --seed ${seed}`,
);
if (flags.keep) console.log(`kept in ${world.root}`);
world.close(flags.keep);
process.exit(problems.length === 0 ? 0 : 1);
