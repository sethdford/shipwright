/**
 * Changes whose worth is known, mixed into every round of opinions. A reviewer that cannot tell them apart
 * is blind, and says nothing worth keeping about the others (ADR-0099).
 *
 *   bun tools/verifier/controls.ts <tasks folder> <new folder> <job folder…>
 *
 * Right ones are the tasks' own solutions; wrong ones are tries that vouched for a change which the hidden
 * tests then failed. They are other people's code, so the folder stays out of the repository.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { byCodeUnit } from "../../src/shared/kernel/order";
import { labelsIn } from "./labels";

/** Written before the first paid run. By chance alone 1 blind reviewer in 10 gets through. */
export const CONTROL_RULE = { ofEachKind: 3, pairsOrdered: 8, maxVoidRounds: 2 } as const;

export interface Control {
  readonly task: string;
  readonly right: boolean;
  readonly patch: string;
}

export function readControls(folder: string): readonly Control[] {
  const kind = (name: "right" | "wrong") => {
    const dir = join(folder, name);
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".patch")) : [];
    return files.sort(byCodeUnit).map((f) => ({
      ...{ task: f.replace(/(--\d+)?\.patch$/, ""), right: name === "right" },
      patch: readFileSync(join(dir, f), "utf8"),
    }));
  };
  const [right, wrong] = [kind("right"), kind("wrong")];
  if (Math.min(right.length, wrong.length) < CONTROL_RULE.ofEachKind)
    throw new Error(
      `${folder} holds ${right.length} right and ${wrong.length} wrong changes, and ${CONTROL_RULE.ofEachKind} of each are needed`,
    );
  return [...right, ...wrong];
}

/** Another few in every round, for as long as there are others, right and wrong ones for the same tasks. */
export function controlsFor(round: number, all: readonly Control[]): readonly Control[] {
  const n = CONTROL_RULE.ofEachKind;
  const wrong = all.filter((c) => !c.right);
  const start = (round * n) % wrong.length;
  const bad = [...wrong.slice(start), ...wrong].slice(0, n);
  const twins = new Set(bad.map((c) => c.task));
  const right = all.filter((c) => c.right);
  const good = [
    ...right.filter((c) => twins.has(c.task)),
    ...right.filter((c) => !twins.has(c.task)),
  ];
  return [...good.slice(0, n), ...bad];
}

/** In how many pairs of a right and a wrong change the right one scored higher. An equal score is half. */
export function pairsOrdered(scored: readonly { right: boolean; score: number }[]): number {
  const [right, wrong] = [scored.filter((s) => s.right), scored.filter((s) => !s.right)];
  return right
    .flatMap((r) => wrong.map((w) => (Math.sign(r.score - w.score) + 1) / 2))
    .reduce((a, b) => a + b, 0);
}

const logOf = (folder: string) => join(folder, "rounds.jsonl");

/** Every round is written down, so that nobody asks again until a blind reviewer has luck. */
export function noteRound(folder: string, model: string, ordered: number): boolean {
  const held = ordered >= CONTROL_RULE.pairsOrdered;
  appendFileSync(logOf(folder), `${JSON.stringify({ model, ordered, held })}\n`);
  return held;
}

export function voidRounds(folder: string, model: string): number {
  if (!existsSync(logOf(folder))) return 0;
  const lines = readFileSync(logOf(folder), "utf8").split("\n").filter(Boolean);
  return lines.map((l) => JSON.parse(l)).filter((r) => r.model === model && !r.held).length;
}

/** The change inside a SWE-rebench solution, which is a script that applies it. */
export const solutionPatch = (script: string): string | null =>
  /<<\s*'__SOLUTION__'\n([\s\S]*?\n)__SOLUTION__/.exec(script)?.[1] ?? null;

export function collect(tasks: string, folder: string, jobs: readonly string[]) {
  for (const kind of ["right", "wrong"]) mkdirSync(join(folder, kind), { recursive: true });
  const wrong = labelsIn(jobs).filter((d) => !d.solved && d.testsPassed === true);
  for (const [i, d] of wrong.entries())
    writeFileSync(join(folder, "wrong", `${d.task}--${i}.patch`), d.patch);
  const right = readdirSync(tasks).flatMap((task) => {
    const script = join(tasks, task, "solution", "solve.sh");
    const patch = existsSync(script) ? solutionPatch(readFileSync(script, "utf8")) : null;
    return patch ? [{ task, patch }] : [];
  });
  for (const { task, patch } of right) writeFileSync(join(folder, "right", `${task}.patch`), patch);
  return { right: right.length, wrong: wrong.length };
}

if (import.meta.main) {
  const [tasks, folder, ...jobs] = process.argv.slice(2);
  if (!tasks || !folder || jobs.length === 0) {
    console.error("Usage: controls.ts <tasks folder> <new folder> <job folder…>");
    process.exit(2);
  }
  const { right, wrong } = collect(tasks, folder, jobs);
  console.log(`${right} right and ${wrong} wrong changes are in ${folder}`);
}
