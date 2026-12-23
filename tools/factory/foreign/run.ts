/**
 * Does Shipwright work on a project it has never seen? `bun run foreign` gives real issues of other
 * projects to the whole pipeline, each on a computer of its own with a stand-in for GitHub, so
 * nothing is posted upstream. Each try prints one line of JSON for the merge record.
 *
 *   bun run foreign check [case…]      the hidden tests fail before the fix and pass after it
 *   bun run foreign rehearse [case…]   the pipeline with a scripted engineer that knows the fix
 *   bun run foreign [case…]            the real model; it costs money
 *
 * Without a case it takes all of `cases.ts`. The old issues of Shipwright itself (`old-issues.ts`)
 * run only when they are named, such as `issue-9236`.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { livePipelines, readJournal, stageCosts } from "../evidence";
import { checkoutResult } from "../hidden-tests";
import { createWorld, hasModelSignIn, type World } from "../world";
import { CASES, type ForeignCase } from "./cases";
import { OLD_ISSUES } from "./old-issues";
import { filesAt, hiddenTestsFail, setUp, unfair } from "./project";
import { rehearse } from "./rehearsal";
import { outcomeOf, type Try, tryLine } from "./result";
import { TOOL_ENV, useRealToolchains } from "./toolchains";

const RUN_USD = 10;
const RUN_MS = 5_400_000;

async function until(holds: () => boolean, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    if (holds()) return true;
    await Bun.sleep(500);
  }
  return holds();
}

function judge(world: World, c: ForeignCase, env: Readonly<Record<string, string>>) {
  const dir = join(world.root, "hidden");
  const missing = checkoutResult(world, c.title, dir);
  return missing
    ? { pull: false, wrong: missing }
    : { pull: true, wrong: hiddenTestsFail(c, dir, env) };
}

async function drive(world: World, c: ForeignCase): Promise<boolean> {
  await world.shipwright("cost", "budget", "set", String(RUN_USD)).exited;
  world.github.store.createIssue({ title: c.title, body: c.body, labels: ["shipwright"] });
  const daemon = world.shipwright("daemon", "start");
  const reaped = () => readJournal(world.state).some((e) => e.type === "daemon.reap");
  const ended = await until(reaped, Date.now() + RUN_MS);
  await world.shipwright("daemon", "stop").exited;
  await until(() => livePipelines(world.home).length === 0, Date.now() + 30_000);
  daemon.kill();
  return ended;
}

export async function attempt(c: ForeignCase, live: boolean, keep: boolean): Promise<Try> {
  const started = new Date();
  let own: Readonly<Record<string, string>> = {};
  const world = createWorld({
    ...(live ? {} : { respond: rehearse(c) }),
    fill: (work) => filesAt(c, `${c.fix}^`, work),
    prepare: (work, worldEnv) => {
      own = worldEnv;
      setUp(c, work, worldEnv);
    },
    env: TOOL_ENV,
    dailyCapUsd: RUN_USD,
    daemon: { max_retries: 0, max_parallel: 1 },
  });
  try {
    const ended = await drive(world, c);
    const { pull, wrong } = judge(world, c, own);
    const journal = readJournal(world.state);
    const logs = world.logs();
    const result = outcomeOf({ ended, pull, wrong, journal, logs });
    console.log(logs.slice(-30_000));
    for (const line of stageCosts(journal)) console.log(`    ${line}`);
    if (wrong) console.log(`    ${wrong.replaceAll("\n", "\n    ")}`);
    if (keep) console.log(`    kept in ${world.root}`);
    return {
      ...result,
      repo: c.repo,
      issue_url: c.url ?? `https://github.com/${c.repo}/commit/${c.fix}`,
      started_at: started.toISOString(),
      minutes: Math.round((Date.now() - started.getTime()) / 6000) / 10,
    };
  } finally {
    world.close(keep);
  }
}

function chosen(names: readonly string[]): readonly ForeignCase[] {
  const known = [...CASES, ...OLD_ISSUES];
  const unknown = names.find((n) => !known.some((c) => c.name === n));
  if (unknown) {
    console.error(`Unknown case ${unknown}. Known: ${known.map((c) => c.name).join(", ")}`);
    process.exit(2);
  }
  return names.length === 0 ? CASES : known.filter((c) => names.includes(c.name));
}

function check(cases: readonly ForeignCase[]): number {
  const env = { ...process.env, ...TOOL_ENV } as Record<string, string>;
  const problems = cases.map((c) => {
    const why = unfair(c, env);
    console.log(`${why ? "✗" : "✓"} ${c.name}${why ? `: ${why}` : ""}`);
    return why;
  });
  return problems.some(Boolean) ? 1 : 0;
}

if (import.meta.main) {
  const words = process.argv.slice(2).filter((a) => a !== "--keep");
  const keep = process.argv.includes("--keep");
  useRealToolchains();
  const mode = words[0] === "check" || words[0] === "rehearse" ? words.shift() : "live";
  const cases = chosen(words);
  if (mode === "check") process.exit(check(cases));
  if (mode === "live" && !hasModelSignIn()) {
    console.error("This needs the real model: set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.");
    process.exit(2);
  }
  const tries: Try[] = [];
  for (const c of cases) {
    console.log(`▸ ${c.name}: ${c.title} (${c.repo})`);
    const t = await attempt(c, mode === "live", keep);
    tries.push(t);
    const line = tryLine(t);
    if (process.env.FOREIGN_RESULTS) appendFileSync(process.env.FOREIGN_RESULTS, `${line}\n`);
    console.log(line);
  }
  const right = tries.filter((t) => t.outcome === "correct_pr").length;
  console.log(`${right} of ${tries.length} ended in a correct pull request`);
  process.exit(mode === "rehearse" && right < tries.length ? 1 : 0);
}
