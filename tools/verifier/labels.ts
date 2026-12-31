/** Changes that hidden tests have graded, as numbers a verifier can learn from. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { filesFromPatch, isTestFile, type Trajectory } from "../../src/contexts/quality";
import { trialOf } from "../benchmark/trials";
import { CRITERIA } from "./criteria";

const Numbers = z.object({
  ...{ turns: z.number(), toolCalls: z.number(), failedCalls: z.number(), edits: z.number() },
  ...{ testRuns: z.number(), lastTestsPassed: z.boolean().nullable(), editsAfterTests: z.number() },
});
export const Opinions = z.array(
  z.object(Object.fromEntries(CRITERIA.map((c) => [c.id, z.number().nullable()]))),
);

export interface Labelled {
  readonly task: string;
  readonly repo: string;
  readonly agent: string;
  /** What the hidden tests say. */
  readonly solved: boolean;
  readonly lines: number;
  readonly files: number;
  readonly testLines: number;
  readonly testsRemoved: number;
  /** What the project's own tests said after the build; null when nobody asked. */
  readonly testsPassed: boolean | null;
  readonly trajectory: Trajectory | null;
  /** One entry for each time that a reviewer scored the change, by criterion, from 0 to 10. */
  readonly opinions: readonly Readonly<Record<string, number | null>>[];
}

const sign = (v: boolean | null): number => (v === null ? 0 : v ? 1 : -1);
const log = (n: number): number => Math.log1p(n);
const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

const small = (d: Labelled): number[] => [log(d.lines), log(d.files), sign(d.testsPassed)];

const work = ({ trajectory: t }: Labelled): number[] =>
  t
    ? [
        ...[log(t.turns), log(t.testRuns), sign(t.lastTestsPassed), log(t.editsAfterTests)],
        t.toolCalls > 0 ? t.failedCalls / t.toolCalls : 0,
      ]
    : [0, 0, 0, 0, 0];

/** For each criterion the mean of the opinions, and how far they are apart. */
const opinion = (d: Labelled): number[] =>
  CRITERIA.flatMap(({ id }) => {
    const said = d.opinions.flatMap((o) => o[id] ?? []);
    if (said.length === 0) return [5, 0];
    return [mean(said), Math.max(...said) - Math.min(...said)];
  });

export const FEATURE_SETS = {
  "size and tests": small,
  everything: (d: Labelled) => [
    ...small(d),
    ...[log(d.testLines), log(d.testsRemoved)],
    ...work(d),
    ...opinion(d),
  ],
} as const;
export type FeatureSet = keyof typeof FEATURE_SETS;

const readJson = (file: string): unknown =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

/** Null for a try that is broken or handed in nothing: there is no change to judge. */
function labelled(dir: string): Labelled | null {
  const trial = trialOf(readJson(join(dir, "result.json")));
  const patchFile = join(dir, "agent", "change.patch");
  const patch = existsSync(patchFile) ? readFileSync(patchFile, "utf8") : "";
  if (!patch.trim() || trial.outcome === "invalid" || trial.outcome === "gave_up") return null;
  const files = filesFromPatch(patch);
  const tests = files.filter((f) => isTestFile(f.path));
  const sum = (ns: readonly number[]) => ns.reduce((a, b) => a + b, 0);
  return {
    ...{ task: trial.task, repo: trial.task.replace(/-\d+$/, ""), agent: trial.agent },
    solved: trial.outcome === "solved",
    lines: sum(files.map((f) => f.additions + f.deletions)),
    files: files.length,
    testLines: sum(tests.map((f) => f.additions)),
    testsRemoved: sum(tests.map((f) => f.deletions)),
    testsPassed: trial.vouched,
    trajectory: Numbers.nullable().parse(readJson(join(dir, "agent", "steps.json"))),
    opinions: Opinions.nullable().parse(readJson(join(dir, "agent", "opinions.json"))) ?? [],
  };
}

/** The folder of every try in Harbor's job folders. */
export function tryFolders(jobs: readonly string[]): readonly string[] {
  const inside = (dir: string) =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(dir, d.name));
  return jobs.flatMap(inside).filter((dir) => existsSync(join(dir, "result.json")));
}

export const labelsIn = (jobs: readonly string[]): readonly Labelled[] =>
  tryFolders(jobs).flatMap((dir) => labelled(dir) ?? []);
