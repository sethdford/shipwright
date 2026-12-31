#!/usr/bin/env bun
/**
 * The tour: every command, run for real through `scripts/sw` on a computer where four runs already
 * happened. Usage: bun run tour [command or group ...]
 *
 * With TOUR_LINES=<file> it judges no answer. It writes there, as lcov, the lines of `src/` that the
 * commands reached, for the scorecard.
 */
import { relative, resolve } from "node:path";
import { commands } from "../../src/cli/commands";
import { addReport, toReport } from "../assurance/coverage";
import { fill, type Setting, type Stop, words } from "./stop";
import { GROUPS, SETTINGS } from "./stops";
import { contradictions } from "./story";
import { dayOf } from "./today";
import { type Answer, createTourWorld, STOPPED, type TourWorld } from "./world";

type Problems = string[];
interface Job {
  readonly name: string;
  readonly setting?: Setting;
  readonly work: (world: TourWorld, problems: Problems) => Promise<void>;
}

const WORKERS = 4;
const ROOT = resolve(import.meta.dir, "../..");
const linesFile = process.env.TOUR_LINES;
const reached = new Map<string, Map<number, boolean>>();
const onCoverage = linesFile
  ? (lcov: string, from: string) =>
      addReport(reached, lcov, (file) => relative(ROOT, resolve(from, file)))
  : undefined;
const SHOWN = 600;

/** The start and the end of a long answer: `demo` names what failed after its first 600 characters. */
function shown(a: Answer): string {
  const all = `${a.out}\n${a.err}`.trim();
  if (all.length <= 4 * SHOWN) return all;
  return `${all.slice(0, SHOWN)}\n[...]\n${all.slice(-3 * SHOWN)}`;
}

/** On CI a missing program is a problem; on a person's computer that stop is left out, aloud. */
function canRun(stop: Stop): boolean {
  if (!stop.needs || process.env.CI || Bun.which(stop.needs)) return true;
  console.log(`- ${words(stop).join(" ")}: left out, ${stop.needs} is not installed`);
  return false;
}

const SLOW_MS = 15_000;

/** A command that takes long is named as it happens: a stopped CI job shows where it was. */
async function type(
  world: TourWorld,
  argv: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<Answer> {
  const slow = setTimeout(() => console.log(`… ${argv.join(" ")} takes long`), SLOW_MS);
  try {
    return await world.runWith(env, ...argv);
  } finally {
    clearTimeout(slow);
  }
}

type Found = Record<string, string>;

async function visit(stop: Stop, world: TourWorld, found: Found, problems: Problems) {
  const argv = fill(words(stop), found);
  const typed = argv.join(" ");
  const answer = await type(world, argv, stop.env);
  const code = stop.code ?? 0;
  const said = stop.says.exec(`${answer.out}\n${answer.err}`.trim());
  if (answer.code !== code) {
    problems.push(`${typed}: exit code ${answer.code}, expected ${code}\n${shown(answer)}`);
  } else if (!said) {
    problems.push(`${typed}: does not say ${stop.says}\n${shown(answer)}`);
  }
  Object.assign(found, said?.groups);
}

/** `paused` answers "paused" (0) to everything it does not understand, so that nothing starts. */
const FAILS_CLOSED = new Set(["paused"]);

/** Every command explains itself, and refuses an option that it does not have. */
async function manners(name: string, world: TourWorld, problems: Problems): Promise<void> {
  const help = await type(world, [name, "--help"]);
  if (help.code !== 0 || !shown(help).includes(name)) {
    problems.push(`${name} --help: exit code ${help.code}\n${shown(help)}`);
  }
  const bad = await type(world, [name, "--no-such-option"]);
  const refused = bad.code !== 0 || FAILS_CLOSED.has(name);
  if (!refused || bad.code === STOPPED || !shown(bad)) {
    problems.push(`${name} --no-such-option: not refused, exit code ${bad.code}\n${shown(bad)}`);
  }
}

function jobsFor(only: readonly string[]): Job[] {
  const wanted = (name: string) => only.length === 0 || only.includes(name);
  const groups = Object.entries(GROUPS).map(([name, stops]): Job => {
    const all = only.includes(name);
    const mine = stops.filter((stop) => all || wanted(words(stop)[0] ?? "")).filter(canRun);
    return {
      name,
      ...(SETTINGS[name] ? { setting: SETTINGS[name] } : {}),
      work: async (world, problems) => {
        const found: Found = {};
        for (const stop of mine) await visit(stop, world, found, problems);
      },
    };
  });
  const names = commands.map((c) => c.name).filter(wanted);
  const share = Math.ceil(names.length / WORKERS);
  const lots = Array.from({ length: WORKERS }, (_, i) => names.slice(i * share, (i + 1) * share));
  const polite = lots.map(
    (lot, i): Job => ({
      name: `help and bad input ${i + 1}`,
      work: async (world, problems) => {
        for (const name of lot) await manners(name, world, problems);
      },
    }),
  );
  const story: Job = {
    name: "same story",
    work: async (world, problems) => void problems.push(...(await contradictions(world))),
  };
  return [...groups, ...polite, ...(only.length === 0 ? [story] : [])];
}

/** A job that saw midnight runs again: the costs of its story are not from today any more. */
async function runJob(job: Job): Promise<Problems> {
  const day = dayOf(Date.now());
  const problems = await runOnce(job);
  return problems.length > 0 && dayOf(Date.now()) !== day ? runOnce(job) : problems;
}

async function runOnce(job: Job): Promise<Problems> {
  const world = await createTourWorld({ ...job.setting, ...(onCoverage ? { onCoverage } : {}) });
  const problems: Problems = [];
  const started = Date.now();
  try {
    await job.work(world, problems);
  } finally {
    world.close();
  }
  const mark = problems.length === 0 ? "✓" : "✗";
  console.log(`${mark} ${job.name} (${Math.round((Date.now() - started) / 1000)} s)`);
  return problems;
}

const queue = jobsFor(process.argv.slice(2));
const problems: Problems = [];
await Promise.all(
  Array.from({ length: WORKERS }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) problems.push(...(await runJob(job)));
  }),
);
if (linesFile) {
  await Bun.write(linesFile, toReport(reached));
  process.exit(0);
}
for (const problem of problems) console.error(`\n✗ ${problem}`);
console.log(problems.length === 0 ? "\nEvery command holds." : `\n${problems.length} problem(s).`);
process.exit(problems.length === 0 ? 0 : 1);
