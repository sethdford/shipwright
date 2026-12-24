/**
 * Do stored lessons help the real model? `bun run lessons:compare [rounds]` builds the same issues in
 * the same shop with and without them, each in a computer of its own with the whole pipeline, and a
 * hidden test judges the code. Both sides have the same lessons in the store; one side may not read them.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DurabilityRunLessons } from "../../../src/adapters/delivery/run-lessons";
import { BunProcessRunner } from "../../../src/adapters/process/bun-process-runner";
import { durabilitySession } from "../../../src/adapters/state/build-durable-ports";
import { symptomOf, symptomSignature } from "../../../src/contexts/learning/domain/run-lessons";
import { livePipelines, readJournal, stageCosts } from "../evidence";
import { checkoutResult } from "../hidden-tests";
import { testText } from "../planted-cases";
import { createWorld, hasModelSignIn, type World, type WorldOptions } from "../world";
import { LESSON_ISSUES, type LessonIssue } from "./issues";
import { OLDER_SHOP } from "./project";
import { type Built, compared, readRun, type Side } from "./result";

const RUN_USD = 2;
const ALL_USD = 40;
const RUN_MS = 1_200_000;
const AT_ONCE = 3;

export const signatureOf = (issue: LessonIssue): string | undefined => {
  const symptom = issue.past && symptomOf(issue.past.error);
  return symptom ? symptomSignature(symptom) : undefined;
};

/** Stores the lessons the way a run does that repaired something. */
async function learn(world: World): Promise<void> {
  const env = { HOME: world.home, SHIPWRIGHT_STATE_DIR: world.state };
  const session = durabilitySession(env);
  const lessons = new DurabilityRunLessons(env, session.get(), new BunProcessRunner());
  for (const { name, past } of LESSON_ISSUES) {
    if (past) {
      await lessons.repaired(
        { repoRoot: world.work, runId: `past-${name}` },
        { stage: "test", ...past },
      );
    }
  }
  await session.close();
}

async function until(holds: () => boolean, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    if (holds()) return true;
    await Bun.sleep(500);
  }
  return holds();
}

function judge(world: World, issue: LessonIssue): string | null {
  const dir = join(world.root, "hidden");
  const missing = checkoutResult(world, issue.title, dir);
  if (missing) return missing;
  const file = "test/hidden.test.ts";
  // The agent may have changed the helper that the hidden test uses.
  writeFileSync(join(dir, "test/open-shop.ts"), OLDER_SHOP["test/open-shop.ts"] ?? "");
  writeFileSync(join(dir, file), testText(issue, issue.proof));
  const run = Bun.spawnSync([process.execPath, "test", `./${file}`], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: world.home },
    timeout: 60_000,
  });
  return run.exitCode === 0 ? null : run.stderr.toString().slice(-1500);
}

export async function build(
  issue: LessonIssue,
  side: Side,
  round: number,
  respond?: WorldOptions["respond"],
): Promise<Built> {
  const world = createWorld({
    ...(respond ? { respond } : {}),
    project: OLDER_SHOP,
    dailyCapUsd: RUN_USD,
    daemon: { max_retries: 0, max_parallel: 1 },
    env: { SHIPWRIGHT_RUN_LESSONS: side === "with" ? "always" : "off" },
  });
  try {
    await learn(world);
    await world.shipwright("cost", "budget", "set", String(RUN_USD)).exited;
    world.github.store.createIssue({
      title: issue.title,
      body: issue.body,
      labels: ["shipwright"],
    });
    const daemon = world.shipwright("daemon", "start");
    const reaped = () => readJournal(world.state).some((e) => e.type === "daemon.reap");
    const ended = await until(reaped, Date.now() + RUN_MS);
    await world.shipwright("daemon", "stop").exited;
    await until(() => livePipelines(world.home).length === 0, Date.now() + 30_000);
    daemon.kill();
    const journal = readJournal(world.state);
    const run = readRun(journal, signatureOf(issue));
    const costs = journal
      .filter((e) => e.type === "cost.record")
      .map((e) => Number(e.data.costUsd));
    const costUsd = costs.reduce((a, b) => a + b, 0);
    const wrong = judge(world, issue);
    const built = { issue: issue.name, side, round, wrong, broken: !ended || run.iterations === 0 };
    print({ ...built, ...run, costUsd }, run.offered, stageCosts(journal), world.logs());
    return { ...built, ...run, costUsd };
  } finally {
    // Kept: the computer this runs on is thrown away.
    world.close(true);
  }
}

function print(b: Built, offered: boolean, costs: readonly string[], logs: string): void {
  const how = b.broken ? "broken" : b.wrong ? "wrong" : "right";
  const lesson = b.given ? "the lesson was given" : offered ? "only other lessons" : "no lesson";
  console.log(
    `${how}: ${b.issue} ${b.side} lessons, round ${b.round}: ${b.iterations} iteration(s), ${b.repairs} failed stage(s), $${b.costUsd.toFixed(3)}, ${b.seconds} s, ${lesson}`,
  );
  for (const line of costs) console.log(`    ${line}`);
  if (b.wrong) console.log(`    ${b.wrong.replaceAll("\n", "\n    ")}`);
  if (b.wrong || b.broken) console.log(logs.slice(-3000));
}

async function buildAll(rounds: number): Promise<readonly Built[]> {
  const queue = Array.from({ length: rounds }, (_, round) =>
    LESSON_ISSUES.flatMap((issue) =>
      (["with", "without"] as const).map((side) => ({ issue, side, round: round + 1 })),
    ),
  ).flat();
  const done: Built[] = [];
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      if (done.reduce((sum, b) => sum + b.costUsd, 0) >= ALL_USD) return;
      done.push(await build(job.issue, job.side, job.round));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return done;
}

if (import.meta.main) {
  const rounds = Number(process.argv[2] ?? 1);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) {
    console.error("Give the number of rounds, from 1 to 5.");
    process.exit(2);
  }
  if (!hasModelSignIn()) {
    console.error("This needs the real model: set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.");
    process.exit(2);
  }
  const done = await buildAll(rounds);
  console.log(`\n${compared(done)}`);
  // The numbers are the result. Only a comparison that did not measure enough fails.
  const broken = done.filter((b) => b.broken).length;
  if (done.length < rounds * LESSON_ISSUES.length * 2 || broken > done.length / 5) process.exit(1);
}
