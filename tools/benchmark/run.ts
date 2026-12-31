/**
 * Runs both contestants on every task of a folder that prepare-tasks.ts made. IT SPENDS REAL MONEY.
 *
 *   bun tools/benchmark/run.ts <tasks> <jobs> <bundle.tar.gz> --tries <n> --budget <usd> [--hours <n>] \\
 *     [--contestants <name,name…>]
 *
 * It can be started again with the same jobs folder: a try that has a valid result is not repeated.
 */
import { readdirSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CONTESTANTS, type ContestantName, contestantsIn, runTry, signIn } from "./harbor";
import { type Trial, trialsIn } from "./trials";

export interface Slot {
  readonly task: string;
  readonly contestant: ContestantName;
  readonly n: number;
}

/** The contestants take turns at going first, so a busy hour on the model's side hits all of them. */
export function slotsFor(
  tasks: readonly string[],
  tries: number,
  who: readonly ContestantName[] = CONTESTANTS,
): readonly Slot[] {
  const rounds = Array.from({ length: tries }, (_, i) => i + 1);
  return rounds.flatMap((n) =>
    tasks.flatMap((task, i) => {
      const order = (i + n) % 2 === 0 ? who : [...who].reverse();
      return order.map((contestant) => ({ task, contestant, n }));
    }),
  );
}

export interface RunLimits {
  readonly budgetUsd: number;
  readonly deadlineMs: number;
}

export interface RunPorts {
  play(slot: Slot): Promise<Trial | null>;
  done(slot: Slot): Trial | null;
  now(): number;
  freeGb(): number;
  say(line: string): void;
}

/** A try that something else broke is made again, but not for ever: a task may break every time. */
const ATTEMPTS = 3;
/** A compiled project can take 20 GB, and a contestant must not fail because the disk was full before it began. */
const ROOM_GB = 25;
/** A try whose cost nobody knows still counts against the budget. */
const UNKNOWN_COST_USD = 5;
/** What Harbor calls it, for both contestants. */
const REFUSED = "ApiUsageLimitError";

function lineFor(slot: Slot, trial: Trial | null): string {
  const who = `${slot.task} ${slot.contestant} ${slot.n}`;
  if (!trial) return `${who}: Harbor wrote no result`;
  const cost = trial.costUsd === null ? "cost unknown" : `$${trial.costUsd.toFixed(2)}`;
  return `${who}: ${trial.outcome} (${trial.ended}), ${cost}, ${trial.minutes ?? "?"} min`;
}

/** Plays every slot that has no valid result yet. Returns why it stopped early, or null. */
export async function playAll(
  slots: readonly Slot[],
  limits: RunLimits,
  ports: RunPorts,
): Promise<string | null> {
  let spent = 0;
  for (const slot of slots) {
    let outcome = ports.done(slot)?.outcome ?? "invalid";
    for (let attempt = 1; attempt <= ATTEMPTS && outcome === "invalid"; attempt++) {
      if (spent >= limits.budgetUsd) return `the budget of $${limits.budgetUsd} is spent`;
      if (ports.now() >= limits.deadlineMs) return "the time is up";
      if (ports.freeGb() < ROOM_GB) return `the disk has less than ${ROOM_GB} GB left`;
      const trial = await ports.play(slot);
      spent += trial?.costUsd ?? UNKNOWN_COST_USD;
      ports.say(lineFor(slot, trial));
      if (trial?.ended === REFUSED) return "the model account refused more work";
      outcome = trial?.outcome ?? "invalid";
    }
  }
  return null;
}

async function main(): Promise<number> {
  const options = {
    tries: { type: "string" },
    budget: { type: "string" },
    hours: { type: "string", default: "5" },
    contestants: { type: "string", default: "" },
  } as const;
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [folder, jobs, bundle] = positionals;
  const [tries, budgetUsd, hours] = [values.tries, values.budget, values.hours].map(Number);
  if (!folder || !jobs || !bundle || !tries || !budgetUsd || !hours) {
    console.error(
      "Usage: run.ts <tasks> <jobs> <bundle> --tries <n> --budget <usd> [--hours <n>] [--contestants <a,b>]",
    );
    return 2;
  }
  const nameOf = (s: Slot) => `${s.task}--${s.contestant}--${s.n}`;
  const limits = { budgetUsd, deadlineMs: Date.now() + hours * 3_600_000 };
  const who = contestantsIn(values.contestants);
  if (who.includes("plain-pi") && !signIn("plain-pi", process.env).ANTHROPIC_API_KEY) {
    console.error(
      "plain-pi needs an API key in BENCH_PI_API_KEY: a subscription is for Claude Code",
    );
    return 2;
  }
  const slots = slotsFor(readdirSync(folder).sort(), tries, who);
  const stopped = await playAll(slots, limits, {
    play: (s) => {
      const task = join(folder, s.task);
      return runTry({ task, contestant: s.contestant, bundle, jobs, name: nameOf(s) });
    },
    done: (s) => trialsIn(join(jobs, nameOf(s)))[0] ?? null,
    now: Date.now,
    freeGb: () => {
      const disk = statfsSync(folder);
      return (disk.bavail * disk.bsize) / 1e9;
    },
    say: console.log,
  });
  console.log(stopped ? `Stopped early: ${stopped}. Start it again to go on.` : "All tries done.");
  return 0;
}

if (import.meta.main) process.exit(await main());
