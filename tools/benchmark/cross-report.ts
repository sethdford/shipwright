/** What the cross-tests of graded changes show: how often a change is right when another one's tests pass it. */
import { wilson } from "../../src/shared/kernel/odds";
import type { Cell } from "./cross-command";

export interface CrossTask {
  readonly task: string;
  readonly changes: readonly {
    readonly id: string;
    readonly solved: boolean;
    readonly vouched: boolean | null;
  }[];
  readonly commands: Readonly<Record<string, readonly string[]>>;
  /** `cells[code][tests]`: each command of a change's tests, run on the code of another change. */
  readonly cells: Readonly<Record<string, Readonly<Record<string, readonly Cell[]>>>>;
}

/**
 * - `agrees`: the other's tests pass here, and did not pass before any change.
 * - `differs`: one of them fails on what this change does.
 * - `unknown`: there are no such tests, or they can't run here.
 */
export type Word = "agrees" | "differs" | "unknown";

/** What the tests of `by` say about the change `of`. */
export function wordOf(t: CrossTask, of: string, by: string): Word {
  const own = t.cells[by]?.[by] ?? [];
  const here = t.cells[of]?.[by] ?? [];
  const before = t.cells.base?.[by] ?? [];
  const sound = own.flatMap((c, i) => (c.is === "pass" ? [i] : []));
  if (sound.some((i) => here[i]?.is === "fail")) return "differs";
  const telling = sound.filter(
    (i) => here[i]?.is === "pass" && before[i] && before[i].is !== "pass",
  );
  return telling.length > 0 ? "agrees" : "unknown";
}

/** Both ways: each one's tests say what they can about the other. */
export function pairWord(t: CrossTask, a: string, b: string): Word {
  const both = [wordOf(t, a, b), wordOf(t, b, a)];
  if (both.includes("differs")) return "differs";
  return both.includes("agrees") ? "agrees" : "unknown";
}

interface Judged {
  readonly task: string;
  readonly solved: boolean;
  readonly word: Word;
}

const pairsOf = (t: CrossTask): readonly Judged[] =>
  t.changes.flatMap((a) =>
    t.changes
      .filter((b) => b.id !== a.id)
      .map((b) => ({ task: t.task, solved: a.solved, word: pairWord(t, a.id, b.id) })),
  );

const percent = (n: number): string => `${Math.round(n * 100)}%`;

function row(name: string, of: readonly Judged[]): string {
  const right = of.filter((j) => j.solved).length;
  const range = wilson(right, of.length);
  const share =
    of.length === 0
      ? "–"
      : `${percent(right / of.length)} (${percent(range.low)} to ${percent(range.high)})`;
  return `| ${name} | ${of.length} | ${right} | ${share} | ${new Set(of.map((j) => j.task)).size} |`;
}

export function renderCross(all: readonly CrossTask[]): string {
  const judged = all.flatMap(pairsOf);
  const by = (word: Word) => judged.filter((j) => j.word === word);
  return [
    "| The other change's tests | Changes | Right | Share | Tasks |",
    "| --- | --- | --- | --- | --- |",
    row("say nothing asked (all)", judged),
    row("agree", by("agrees")),
    row("differ", by("differs")),
    row("cannot tell", by("unknown")),
  ].join("\n");
}
