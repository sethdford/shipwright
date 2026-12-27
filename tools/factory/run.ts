import { collect, livePipelines, readJournal, stageCosts, watchPipelines } from "./evidence";
import { hiddenFailures, tooManyMissed } from "./hidden-tests";
import { allOf, slowFirst, takeCount, takePart } from "./part";
import { alwaysTrue } from "./rules";
import { labeled, SCENARIOS, type Scenario } from "./scenarios";
import { createWorld, hasModelSignIn, type World } from "./world";

/** After the last issue is settled the daemon runs on: a rule may only break then. */
const SETTLE_MS = 6000;
const STOP_MS = 30_000;

type Daemon = ReturnType<World["shipwright"]>;

async function until(holds: () => boolean, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    if (holds()) return true;
    await Bun.sleep(200);
  }
  return holds();
}

const DAEMON = { start: ["daemon", "start"], stop: ["daemon", "stop"] };

function startDaemon(
  world: World,
  output: string[],
  command: readonly string[] = DAEMON.start,
): Daemon {
  const daemon = world.shipwright(...command);
  for (const stream of [daemon.stdout, daemon.stderr]) {
    void new Response(stream).text().then((text) => output.push(text));
  }
  return daemon;
}

/** Runs the daemon to the end of the scenario; returns why that went wrong, if it did. */
async function drive(s: Scenario, world: World, output: string[]) {
  const deadline = Date.now() + s.deadlineS * 1000;
  const { start, stop: end } = s.commands ?? DAEMON;
  let daemon = startDaemon(world, output, start);
  if (s.crashWhen) {
    const { crashWhen } = s;
    if (!(await until(() => crashWhen(world), deadline))) output.push("the crash never came");
    process.kill(world.daemonPid() ?? daemon.pid, "SIGKILL");
    await daemon.exited;
    daemon = startDaemon(world, output);
  }
  const wrong: string[] = [];
  if (s.person) {
    const { when, does } = s.person;
    if (!(await until(() => when(world), deadline))) wrong.push("nothing waited for the person");
    const code = await does(world).exited;
    if (code !== 0) wrong.push(`what the person did failed with exit code ${code}`);
  }
  const beside = s
    .beside?.(world, () => s.over(world) || Date.now() > deadline)
    .then((problems) => wrong.push(...problems));
  // Once something went wrong beside the daemon, the end may never come.
  await until(() => s.over(world) || wrong.length > 0, deadline);
  const finished = s.over(world);
  await beside;
  await Bun.sleep(SETTLE_MS);
  // A command that starts daemons in the background has done its part.
  const crashed = s.commands && daemon.exitCode === 0 ? null : daemon.exitCode;
  const stop = world.shipwright(...end);
  await stop.exited;
  const stopped = await until(() => daemon.exitCode !== null, Date.now() + STOP_MS);
  if (!stopped) daemon.kill("SIGKILL");
  const problems = [
    ...wrong,
    ...(finished ? [] : [`not finished after ${s.deadlineS} s`]),
    ...(crashed === null ? [] : [`the daemon ended by itself with exit code ${crashed}`]),
  ];
  return { problems, stopped };
}

export interface ScenarioResult {
  readonly name: string;
  readonly problems: readonly string[];
  readonly seconds: number;
  readonly root: string;
}

export async function runScenario(s: Scenario, keep: boolean): Promise<ScenarioResult> {
  const started = Date.now();
  const world = createWorld(s.world);
  const output: string[] = [];
  const watch = watchPipelines(world.home);
  try {
    if (world.dailyCapUsd !== null) {
      await world.shipwright("cost", "budget", "set", String(world.dailyCapUsd)).exited;
    }
    for (const feature of s.issues) labeled(world, feature, s.labels);
    const run = await drive(s, world, output);
    const gone = await until(() => livePipelines(world.home).length === 0, Date.now() + STOP_MS);
    watch.stop();
    const evidence = collect(world, watch.most, run.stopped);
    const maxStarts = 1 + Number(s.world.daemon?.max_retries ?? 2) + (s.crashWhen ? 1 : 0);
    const rules = [...alwaysTrue({ maxStarts, parallel: s.issues.length }), s.expect];
    const missed = hiddenFailures(world, s.hidden ?? (s.live ? s.issues : []));
    const problems = [
      ...run.problems,
      ...(gone ? [] : ["a pipeline outlived the daemon that was stopped"]),
      ...rules.flatMap((rule) => rule(evidence)),
      ...tooManyMissed(missed, s.mayMiss),
    ];
    if (s.live) {
      const right = s.issues.length - missed.length;
      console.log(
        `  spent $${evidence.ledgerUsd.toFixed(2)}, ${right} of ${s.issues.length} right`,
      );
      for (const line of stageCosts(readJournal(world.state))) console.log(`    ${line}`);
      const rounds = world
        .logs()
        .match(/^.*(?:dversarial|The change holds|may be wrong|does not block).*$/gm);
      console.log((rounds ?? ["no adversarial round ran"]).join("\n"));
    }
    if (problems.length > 0 || s.live) {
      console.log(output.join("\n").slice(-4000));
      console.log(world.logs().slice(-12_000));
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    return { name: s.name, problems, seconds, root: world.root };
  } finally {
    watch.stop();
    world.close(keep);
  }
}

/** One scenario in a process of its own, so that scenarios beside each other share nothing. */
async function playAlone(s: Scenario, keep: boolean): Promise<{ code: number; text: string }> {
  const child = Bun.spawn(
    [process.execPath, import.meta.path, s.name, ...(keep ? ["--keep"] : [])],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [out, errors, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const lines = `${out}${errors}`.split("\n").filter((l) => !/^\d+ of \d+ scenarios hold$/.test(l));
  return { code, text: lines.join("\n").trimEnd() };
}

if (import.meta.main) {
  const keep = process.argv.includes("--keep");
  const { part, rest: afterPart } = takePart(process.argv.slice(2));
  const { count: atOnce, rest } = takeCount(afterPart, "--at-once");
  const names = rest.filter((a) => a !== "--keep");
  const unknown = names.find((n) => !SCENARIOS.some((s) => s.name === n));
  if (unknown) {
    console.error(`Unknown scenario ${unknown}. Known: ${SCENARIOS.map((s) => s.name).join(", ")}`);
    process.exit(2);
  }
  const asked = SCENARIOS.filter((s) =>
    names.length === 0 ? !(s.openBug || s.live) : names.includes(s.name),
  );
  const chosen = slowFirst(asked).filter(part);
  if (names.length === 0) {
    for (const s of SCENARIOS) if (s.openBug) console.log(`○ ${s.name}: not run, ${s.openBug}`);
  }
  if (chosen.some((s) => s.live) && !hasModelSignIn()) {
    console.error("A run with the real model needs CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY");
    process.exit(2);
  }
  let failed = 0;
  const playHere = async (s: Scenario): Promise<void> => {
    console.log(`▸ ${s.name}: ${s.shows}`);
    const r = await runScenario(s, keep);
    if (r.problems.length > 0) failed += 1;
    console.log(`${r.problems.length > 0 ? "✗" : "✓"} ${r.name} (${r.seconds} s)`);
    for (const p of r.problems) console.log(`    ${p}`);
    if (keep) console.log(`    kept in ${r.root}`);
  };
  const playBeside = async (s: Scenario): Promise<void> => {
    const { code, text } = await playAlone(s, keep);
    if (code !== 0) failed += 1;
    console.log(text);
  };
  await allOf(chosen, atOnce, atOnce > 1 ? playBeside : playHere);
  console.log(`${chosen.length - failed} of ${chosen.length} scenarios hold`);
  process.exit(failed > 0 ? 1 : 0);
}
