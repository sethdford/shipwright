/** Changes that hidden tests have graded, as numbers a verifier can learn from. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { filesFromPatch, isTestFile, type Trajectory } from "../../src/contexts/quality";
import { trialOf } from "../benchmark/trials";

const Numbers = z.object({
  ...{ turns: z.number(), toolCalls: z.number(), failedCalls: z.number(), edits: z.number() },
  ...{ testRuns: z.number(), lastTestsPassed: z.boolean().nullable(), editsAfterTests: z.number() },
});
const Scores = z.array(z.number().nullable());
const Opinions = z.object({
  claims: z.array(
    z.object({
      sentence: z.string(),
      /** Whether the change has a test for it. */
      tested: z.boolean(),
      scores: z.array(z.object({ code: z.number().nullable(), test: z.number().nullable() })),
    }),
  ),
  safe: Scores,
});
/** What a reviewer said of each claim, from 0 to 10, several times. Null: the evidence cannot tell. */
export type Opinions = z.infer<typeof Opinions>;
/** What came of the tests that an adversarial round wrote against the change, all of which ran (ADR-0053). */
const Attacks = z.object({ rounds: z.number(), found: z.number() });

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
  readonly attacks: z.infer<typeof Attacks> | null;
  readonly opinions: Opinions | null;
  readonly patch: string;
}

/** A number to learn from, and how hard the fit pulls its weight to zero. */
export interface Feature {
  readonly value: number;
  readonly pull: number;
}
/** What was counted, or shown by a test that ran. */
const ran = (value: number): Feature => ({ value, pull: 1 });
/** What a model only said. It needs four times the evidence before it weighs as much. */
const said = (value: number): Feature => ({ value, pull: 4 });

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

const UNSURE = 5;
const known = (xs: readonly (number | null)[]): number[] => xs.flatMap((x) => x ?? []);
const meanOr5 = (xs: readonly (number | null)[]): number =>
  known(xs).length > 0 ? mean(known(xs)) : UNSURE;
const apart = (xs: readonly (number | null)[]): number =>
  known(xs).length > 0 ? Math.max(...known(xs)) - Math.min(...known(xs)) : 0;

const codeOf = (o: Opinions): number[] => o.claims.map((c) => meanOr5(c.scores.map((s) => s.code)));
/** A change is as good as the claim that it does worst. */
export const lowestCode = (o: Opinions): number => Math.min(UNSURE * 2, ...codeOf(o));

function opinion({ opinions: o }: Labelled): Feature[] {
  if (!o || o.claims.length === 0) return [UNSURE, UNSURE, UNSURE, UNSURE, 0, 0].map(said);
  const tests = o.claims.map((c) => (c.tested ? meanOr5(c.scores.map((s) => s.test)) : 0));
  const all = o.claims.flatMap((c) => c.scores.map((s) => s.code));
  return [
    ...[lowestCode(o), mean(codeOf(o)), mean(tests), meanOr5(o.safe)],
    ...[Math.max(...o.claims.map((c) => apart(c.scores.map((s) => s.code))))],
    all.filter((s) => s === null).length / Math.max(1, all.length),
  ].map(said);
}

const attack = ({ attacks }: Labelled): number[] =>
  attacks ? [Math.min(1, attacks.rounds), log(attacks.found)] : [0, 0];

export const FEATURE_SETS = {
  "size and tests": (d: Labelled) => small(d).map(ran),
  everything: (d: Labelled) => [
    ...[...small(d), log(d.testLines), log(d.testsRemoved), ...work(d), ...attack(d)].map(ran),
    ...opinion(d),
  ],
} as const;
export type FeatureSet = keyof typeof FEATURE_SETS;

const readJson = (file: string): unknown =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

export const taskOf = (dir: string): string => trialOf(readJson(join(dir, "result.json"))).task;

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
    attacks: Attacks.nullable().parse(readJson(join(dir, "agent", "attacks.json"))),
    opinions: Opinions.nullable().parse(readJson(join(dir, "agent", "opinions.json"))),
    patch,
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
