/**
 * Compares one agent session with the same session that is told more, on merged changes that hidden tests judge.
 * The rules are written down in docs/benchmark/comparisons.md, before the first paid try. Pure.
 */
import type { Attempt, Exercise } from "./practise";

/** Stop when the aid has solved this many fewer. */
export const STOP_BEHIND = 3;
/** A difference this unlikely by chance counts. */
const SURE = 0.05;

export interface Pair {
  readonly repo: string;
  readonly exercise: Exercise;
}

export interface PlayedPair {
  readonly repo: string;
  readonly sha: string;
  readonly plain: boolean;
  readonly aided: boolean;
}

export interface Versus {
  readonly pairs: readonly PlayedPair[];
  readonly costUsd: number;
  readonly ended: "all played" | "budget" | "the aid is behind";
  readonly verdict: "helps" | "hurts" | "no difference shown";
}

export type Try = (pair: Pair, aided: boolean) => Promise<Attempt>;

/** How likely a split at least this uneven is when both are equally good (exact sign test, two-sided). */
export function chanceOf(more: number, fewer: number): number {
  const all = more + fewer;
  let ways = 1;
  let tail = 0;
  for (let k = 0; k <= Math.min(more, fewer); k++) {
    tail += ways;
    ways = (ways * (all - k)) / (k + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** all);
}

function verdictOf(pairs: readonly PlayedPair[]): Versus["verdict"] {
  const won = pairs.filter((p) => p.aided && !p.plain).length;
  const lost = pairs.filter((p) => p.plain && !p.aided).length;
  if (chanceOf(won, lost) >= SURE) return "no difference shown";
  return won > lost ? "helps" : "hurts";
}

const lead = (pairs: readonly PlayedPair[]): number =>
  pairs.reduce((sum, p) => sum + Number(p.aided) - Number(p.plain), 0);

/** Takes one change from each repository in turn, so an early end still says something about all of them. */
export function inTurns(pairs: readonly Pair[]): readonly Pair[] {
  const seen = new Map<string, number>();
  const turns = pairs.map((pair) => {
    const turn = seen.get(pair.repo) ?? 0;
    seen.set(pair.repo, turn + 1);
    return { pair, turn };
  });
  return turns.sort((a, b) => a.turn - b.turn).map((t) => t.pair);
}

/** Plays each pair once with and once without the aid. Which goes first changes from pair to pair. */
export async function compare(
  pairs: readonly Pair[],
  play: Try,
  budget: { readonly usd: number; readonly dearestUsd: number },
): Promise<Versus> {
  const played: PlayedPair[] = [];
  let costUsd = 0;
  let ended: Versus["ended"] = "all played";
  for (const [i, pair] of inTurns(pairs).entries()) {
    if (costUsd + 2 * budget.dearestUsd > budget.usd) ended = "budget";
    if (lead(played) <= -STOP_BEHIND) ended = "the aid is behind";
    if (ended !== "all played") break;
    const first = await play(pair, i % 2 === 0);
    const second = await play(pair, i % 2 !== 0);
    costUsd += first.costUsd + second.costUsd;
    const [aided, plain] = i % 2 === 0 ? [first, second] : [second, first];
    const { sha } = pair.exercise;
    played.push({ repo: pair.repo, sha, plain: plain.solved, aided: aided.solved });
  }
  return { pairs: played, costUsd, ended, verdict: verdictOf(played) };
}

export function reportVersus(v: Versus, aid: string): string {
  const solved = (key: "plain" | "aided") => v.pairs.filter((p) => p[key]).length;
  return [
    ...v.pairs.map(
      (p) => `${p.repo} ${p.sha.slice(0, 10)}  plain ${p.plain}, with ${aid} ${p.aided}`,
    ),
    `Solved without: ${solved("plain")} of ${v.pairs.length}. With ${aid}: ${solved("aided")}.`,
    `${aid}: ${v.verdict}. Ended: ${v.ended}. Cost: $${v.costUsd.toFixed(2)}`,
  ].join("\n");
}
