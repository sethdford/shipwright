#!/usr/bin/env bun
/**
 * Baking: the factory run for hours, on many issues, with things going wrong on purpose.
 *   bun run bake [--issues 200] [--minutes 110] [--seed N] [--keep]
 * The same seed gives the same issues and faults; the order in which they meet can still differ.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { bakeIssues, bakeModel, flakyGithub, randomFrom } from "./bake-plan";
import { brokenPromises, type IssueEnd, leaks, leftBehind, type Sample } from "./bake-rules";
import { describe, issueEnds, processesOf, sample, secretCommits, worktreesOf } from "./bake-watch";
import { issueFor } from "./engineer";
import { collect, livePipelines, watchPipelines } from "./evidence";
import { alwaysTrue } from "./rules";
import { createWorld, type World } from "./world";

const PARALLEL = 3;
const MAX_RETRIES = 1;
/** Issues that are labeled at one time: the queue is never empty and never long. */
const QUEUE = 6;
const GITHUB_REFUSES = 0.01;
const SAMPLE_MS = 10_000;
const TICK_MS = 500;
const STOP_MS = 60_000;

const { values: flags } = parseArgs({
  options: {
    issues: { type: "string", default: "200" },
    minutes: { type: "string", default: "110" },
    seed: { type: "string", default: String(Math.floor(Date.now() / 86_400_000)) },
    keep: { type: "boolean", default: false },
  },
});
const whole = (name: "issues" | "minutes" | "seed"): number => {
  const value = Number(flags[name]);
  if (Number.isInteger(value) && value > 0) return value;
  console.error(`--${name} needs a whole number above 0, not "${flags[name]}"`);
  process.exit(2);
};
const [count, minutes, seed] = [whole("issues"), whole("minutes"), whole("seed")];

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
  const deadline = Date.now() + minutes * 60_000;
  const random = randomFrom(seed + 1);
  // Two to four kills, all in the first half: the second half shows whether one daemon stays level.
  const killAt = Array.from({ length: 2 + Math.floor(random() * 3) }, () =>
    Math.ceil((random() * count) / 2),
  ).sort((x, y) => x - y);
  const kills: number[] = [];
  const samples: Sample[] = [];
  const problems: string[] = [];
  let daemon = start(world);
  let fed = 0;
  let pauses = 0;
  let sampled = Date.now();
  while (Date.now() < deadline && (fed < plan.length || busy(world))) {
    const next = plan[fed];
    if (next && active(world) < QUEUE) {
      world.github.store.createIssue({ ...issueFor(next.feature), labels: ["shipwright"] });
      fed += 1;
      if (fed % 10 === 0) say(`${fed} of ${count} issues labeled`);
    }
    if (fed >= (killAt[0] ?? Number.POSITIVE_INFINITY) && livePipelines(world.home).length > 0) {
      killAt.shift();
      say("the daemon is killed");
      kills.push(Date.now());
      process.kill(world.daemonPid() ?? daemon.pid, "SIGKILL");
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
    if (Date.now() - sampled >= SAMPLE_MS) {
      samples.push(sample(world));
      sampled = Date.now();
    }
    await Bun.sleep(TICK_MS);
  }
  if (fed < plan.length || busy(world)) {
    problems.push(`not finished after ${minutes} minutes: ${fed} of ${count} issues were started`);
  }
  await world.shipwright("daemon", "stop").exited;
  const stopped = await until(() => daemon.exitCode !== null, Date.now() + STOP_MS);
  if (!stopped) daemon.kill("SIGKILL");
  await until(() => processesOf(world.home).length === 0, Date.now() + STOP_MS);
  return { plan, kills, pauses, samples, problems, stopped };
}

type BakeRun = Awaited<ReturnType<typeof bake>>;

/** A table of what each kind of issue came to. */
function report(ends: readonly IssueEnd[], { samples, kills, pauses }: BakeRun): void {
  const rows = new Map<string, number>();
  for (const { fate, end } of ends) {
    rows.set(`${fate}: ${end}`, (rows.get(`${fate}: ${end}`) ?? 0) + 1);
  }
  for (const [row, n] of [...rows].sort()) console.log(`  ${row} ${n}`);
  const top = (key: "daemonMb" | "processes" | "openFiles") =>
    Math.max(0, ...samples.map((s) => s[key]));
  console.log(
    `  daemon killed ${kills.length} times, paused itself ${pauses} times; at most ${top("daemonMb")} MB, ${top("processes")} processes, ${top("openFiles")} open files`,
  );
}

const world = createWorld({
  respond: bakeModel(bakeIssues(count, seed)),
  githubFault: flakyGithub(GITHUB_REFUSES, seed + 2),
  daemon: { max_parallel: PARALLEL, max_retries: MAX_RETRIES },
});
say(`baking ${count} issues for at most ${minutes} minutes, seed ${seed}`);
const watch = watchPipelines(world.home);
const run = await bake(world);
watch.stop();
const left = processesOf(world.home);
const evidence = collect(world, watch.most, run.stopped);
const ends = issueEnds(world, run.plan, run.kills);
const grown = leaks(run.samples);
// Starts are counted per issue below, where a kill allows one more.
const rules = alwaysTrue({ maxStarts: null, parallel: PARALLEL });
const problems = [
  ...run.problems,
  ...rules.flatMap((rule) => rule(evidence)),
  ...ends.flatMap((issue) => brokenPromises(issue, MAX_RETRIES)),
  ...(grown ?? []),
  ...leftBehind({
    processes: left.length,
    worktrees: worktreesOf(world).length,
    waiting: ends.filter((e) => e.end === "waiting").length,
    inProgress: ends.filter((e) => e.end === "unfinished").length,
    secretCommits: secretCommits(world),
  }),
];
report(ends, run);
if (!grown) console.log("  too short to tell whether anything grows");
for (const pid of left) console.log(`  left: ${describe(pid)}`);
for (const problem of problems) console.log(`✗ ${problem}`);
if (problems.length > 0) console.log(world.logs().slice(-20_000));
console.log(
  problems.length === 0
    ? "✓ no rule broke"
    : `✗ ${problems.length} problems. Again: bun run bake --issues ${count} --seed ${seed}`,
);
if (flags.keep) console.log(`kept in ${world.root}`);
world.close(flags.keep);
process.exit(problems.length === 0 ? 0 : 1);
