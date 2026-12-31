/**
 * Practice on the merged changes of a repository (ADR-0102). No run starts this by itself.
 *
 *   bun tools/practice/run.ts find <repository> [--limit N]               free: finds and proves exercises
 *   bun tools/practice/run.ts play <repository> --budget USD [--limit N]  asks the model, and costs money
 *   bun tools/practice/run.ts compare <repository,…> --with pack|outline|FILE --budget USD [--limit N]
 *                                                                         costs money too (comparison 4)
 *
 * FILE holds lessons, one `<commit> <lesson>` per line, as `play` prints at its end.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { commandAgent } from "../../src/adapters/delivery/command-agent";
import { screenLessonText } from "../../src/adapters/delivery/run-lessons";
import { buildFactPorts } from "../../src/adapters/env/repo-facts";
import { BunProcessRunner } from "../../src/adapters/process/bun-process-runner";
import { durabilitySession } from "../../src/adapters/state/build-durable-ports";
import { type FactPorts, factsInTree, knownFacts, provenTest } from "../../src/contexts/platform";
import type { AgentRunner } from "../../src/shared/kernel/ports";
import { agentPlayer, DEAREST_USD } from "./agent-player";
import { outlineAt, packAt } from "./aids";
import { type Bench, findExercises } from "./exercises";
import { type Exercise, practise, type Session } from "./practise";
import { compare, reportVersus, type Try } from "./versus";

const SHIPWRIGHT = resolve(import.meta.dir, "..", "..");

const VERBS = ["find", "play", "compare"] as const;

export interface Asked {
  readonly verb: (typeof VERBS)[number];
  readonly roots: readonly string[];
  readonly limit: number;
  readonly budgetUsd: number;
  /** For `compare`: what one of the two is told. */
  readonly aid: string;
}

/** What to do, or what is wrong with the words. Asking the model needs a budget that a person typed. */
export function askedFor(argv: readonly string[]): Asked | string {
  const [said, where, ...rest] = argv;
  const verb = VERBS.find((v) => v === said);
  if (!verb || !where) return "say find, play or compare, and a repository";
  const after = (flag: string) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  const limit = Number(after("--limit") ?? 5);
  const budgetUsd = Number(after("--budget") ?? 0);
  const aid = after("--with") ?? "";
  if (!Number.isInteger(limit) || limit < 1) return "--limit needs a whole number";
  if (verb !== "find" && !(budgetUsd > 0)) return `${verb} costs money: say how much with --budget`;
  if (verb === "compare" && !aid) return "compare needs --with pack, outline or a file of lessons";
  return { verb, roots: where.split(",").map((r) => resolve(r)), limit, budgetUsd, aid };
}

export function report({ results, costUsd, left }: Session): string {
  const rows = results.map(
    (r) => `${r.sha.slice(0, 10)}  ${r.outcome}${r.lesson && `: ${r.lesson}`}`,
  );
  const kept = results.filter((r) => r.outcome === "lesson kept");
  const lessons = kept.map((r) => `${r.sha} ${r.lesson}`);
  const end = `${kept.length} of ${results.length} gave a lesson, for $${costUsd.toFixed(2)}`;
  const last = left > 0 ? `${end}; the budget had no room for ${left} more` : end;
  return [...rows, last, ...(lessons.length > 0 ? ["", ...lessons] : [])].join("\n");
}

/** The repository's exercises, or null when nothing is known about running one test file. */
async function exercisesOf(ports: FactPorts, root: string, limit: number) {
  const known = (await knownFacts(ports, root, "HEAD")) ?? (await factsInTree(ports.env, root));
  const oneFile = known && provenTest(known.current)?.oneFile;
  if (!oneFile) {
    console.error(`${root}: how to run one test file is not known. Run \`shipwright prep\` there`);
    return null;
  }
  const bench: Bench = { root, env: ports.env, template: oneFile.split(" ") };
  const exercises = await findExercises(bench, limit);
  for (const e of exercises) console.log(`${e.sha.slice(0, 10)}  ${e.task.split("\n")[0]}`);
  console.log(`${root}: ${exercises.length} merged changes can be used`);
  return { bench, exercises };
}

type Ready = NonNullable<Awaited<ReturnType<typeof exercisesOf>>>;

/** The text that the aided session gets, and which changes it may be tried on. */
function aidOf(asked: Asked, ports: FactPorts) {
  if (asked.aid === "pack") return (r: string, e: Exercise) => packAt(ports, r, `${e.sha}^1`);
  if (asked.aid === "outline") return async (r: string, e: Exercise) => outlineAt(r, `${e.sha}^1`);
  const lessons = readFileSync(asked.aid, "utf8").split("\n").filter(Boolean);
  // A lesson says nothing about itself on the change that taught it.
  const others = (e: Exercise) =>
    lessons.filter((l) => !e.sha.startsWith(l.split(" ", 1)[0] ?? ""));
  return async (_: string, e: Exercise) =>
    others(e)
      .map((l) => `- ${l.slice(l.indexOf(" ") + 1)}`)
      .join("\n");
}

async function versus(asked: Asked, ports: FactPorts, all: readonly Ready[], agent: AgentRunner) {
  const benches = new Map(all.map((r) => [r.bench.root, r.bench]));
  const pairs = all.flatMap((r) =>
    r.exercises.map((exercise) => ({ repo: r.bench.root, exercise })),
  );
  const aid = aidOf(asked, ports);
  const play: Try = async ({ repo, exercise }, aided) => {
    const bench = benches.get(repo);
    if (!bench) throw new Error(`no repository ${repo}`);
    const told = aided ? await aid(repo, exercise) : null;
    return agentPlayer(bench, agent).attempt(exercise, told);
  };
  const budget = { usd: asked.budgetUsd, dearestUsd: DEAREST_USD };
  console.log(reportVersus(await compare(pairs, play, budget), asked.aid));
}

async function main(asked: Asked): Promise<number> {
  const state = durabilitySession(process.env);
  const ports = buildFactPorts(process.env, SHIPWRIGHT, state.get);
  const all: Ready[] = [];
  for (const root of asked.roots) {
    const found = await exercisesOf(ports, root, asked.limit);
    if (!found) return 1;
    all.push(found);
  }
  const [only] = all;
  if (asked.verb === "find" || !only) return 0;
  const agent = commandAgent(process.env, new BunProcessRunner(), state.get(), "practice");
  if (asked.verb === "compare") {
    await versus(asked, ports, all, agent);
    return 0;
  }
  const budget = { usd: asked.budgetUsd, dearestUsd: DEAREST_USD };
  const player = agentPlayer(only.bench, agent);
  console.log(report(await practise(only.exercises, player, screenLessonText, budget)));
  return 0;
}

if (import.meta.main) {
  const asked = askedFor(process.argv.slice(2));
  if (typeof asked === "string") {
    console.error(asked);
    process.exit(2);
  }
  process.exit(await main(asked));
}
