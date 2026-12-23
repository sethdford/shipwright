import { parse } from "yaml";

/**
 * Nothing is released untested: in release.yml every job except the test workflows themselves must
 * wait, directly or through other jobs, for all of `RELEASE_TESTS`, and no `if:` or
 * `continue-on-error` may let a job run after one of them failed.
 */
export const RELEASE_TESTS = [
  "test.yml",
  "ts-check.yml",
  "e2e-smoke.yml",
  "release-bake.yml",
] as const;

interface Job {
  readonly uses?: string;
  readonly needs?: string | readonly string[];
  readonly with?: unknown;
  readonly if?: unknown;
  readonly "continue-on-error"?: unknown;
}
type Jobs = Readonly<Record<string, Job>>;

const RUNS_AFTER_FAILURE = /always\(\)|failure\(\)|cancelled\(\)/;

function needsOf(job: Job | undefined): readonly string[] {
  const needs = job?.needs ?? [];
  return typeof needs === "string" ? [needs] : needs;
}

function waitsFor(jobs: Jobs, name: string, seen: Set<string> = new Set()): Set<string> {
  for (const need of needsOf(jobs[name])) {
    if (seen.has(need)) continue;
    seen.add(need);
    waitsFor(jobs, need, seen);
  }
  return seen;
}

function weakTestJob(name: string, job: Job): string[] {
  const weak = job.if !== undefined || job["continue-on-error"] !== undefined;
  return [
    ...(weak ? [`${name}: a release test may have no if: and no continue-on-error:`] : []),
    // An input could shorten the bake.
    ...(job.with !== undefined ? [`${name}: a release test runs as it is, without with:`] : []),
  ];
}

function ungated(jobs: Jobs, name: string, testJobs: ReadonlyMap<string, string>): string[] {
  const reached = waitsFor(jobs, name);
  const missing = [...testJobs].filter(([, job]) => !reached.has(job)).map(([file]) => file);
  const problems = missing.map((file) => `${name}: does not wait for ${file}`);
  if (RUNS_AFTER_FAILURE.test(String(jobs[name]?.if ?? ""))) {
    problems.push(`${name}: its if: lets it run after a failed test`);
  }
  return problems;
}

/** Why this release workflow could publish a commit whose tests failed or never ran. */
export function findReleaseGate(yaml: string): string[] {
  const jobs: Jobs = (parse(yaml) as { jobs?: Jobs } | null)?.jobs ?? {};
  const testJobs = new Map<string, string>();
  const problems: string[] = [];
  for (const file of RELEASE_TESTS) {
    const uses = `./.github/workflows/${file}`;
    const found = Object.entries(jobs).find(([, job]) => job.uses === uses);
    if (!found) problems.push(`no job runs ${file}`);
    else {
      testJobs.set(file, found[0]);
      problems.push(...weakTestJob(...found));
    }
  }
  const tests = new Set(testJobs.values());
  const others = Object.keys(jobs).filter((name) => !tests.has(name));
  return [...problems, ...others.flatMap((name) => ungated(jobs, name, testJobs))];
}

/** A called workflow shares `github.workflow` with its siblings, so they'd cancel each other. */
export function findSharedConcurrency(file: string, yaml: string): string[] {
  const doc = parse(yaml) as { concurrency?: { group?: string } } | null;
  const group = doc?.concurrency?.group ?? "";
  const own = file.replace(/\.yml$/, "-");
  return group === "" || group.startsWith(own)
    ? []
    : [`${file}: its concurrency group must start with "${own}"`];
}
