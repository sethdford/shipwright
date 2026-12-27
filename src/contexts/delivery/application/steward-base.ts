/**
 * What already fails on the base branch, so that a pull request is not blamed for it (ADR-0017). GitHub
 * checks a pull request merged with the base branch of that moment, and the base commit that it names can be
 * older: main turned red after #9249 opened its pull request, and three fix rounds went into main's own fault.
 */
import {
  type BaseFailures,
  checkKey,
  checkState,
  failureSignatures,
  latestRuns,
} from "../domain/steward-ci";
import type { PullSnapshot, StewardReader } from "../ports";

/** At most this many failed jobs' logs are read per round, and per commit of the base. */
export const MAX_LOGS = 8;
/** Commits of the base branch to look at, besides the one that the pull request names. */
const RECENT = 5;

/** Failure signatures per `(app, check name)` on `sha`. Unknown (unreadable) means none excused. */
async function failingOn(
  reader: StewardReader,
  sha: string,
  headKeys: ReadonlySet<string>,
): Promise<BaseFailures> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return new Map();
  const runs = await reader.checkRuns(sha);
  if (!runs.ok) return new Map();
  const baseFailed = latestRuns(runs.value).filter(
    (r) => checkState(r) === "failed" && headKeys.has(checkKey(r)),
  );
  const entries = await Promise.all(
    baseFailed.slice(0, MAX_LOGS).map(async (run) => {
      if (run.jobId === null) return [checkKey(run), new Set<string>()] as const;
      const log = await reader.jobLog(run.jobId);
      return [checkKey(run), log.ok ? failureSignatures(log.value) : new Set<string>()] as const;
    }),
  );
  return new Map(entries);
}

/** The same for the pull request's base commit and the newest commits of its base branch together. */
export async function failingOnBase(
  reader: StewardReader,
  pull: Pick<PullSnapshot, "baseSha" | "baseRef">,
  headKeys: ReadonlySet<string>,
): Promise<BaseFailures> {
  const recent = pull.baseRef ? await reader.recentCommits?.(pull.baseRef, RECENT) : undefined;
  const shas = new Set([pull.baseSha, ...(recent?.ok ? recent.value : [])]);
  const all = await Promise.all([...shas].map((sha) => failingOn(reader, sha, headKeys)));
  const together = new Map<string, Set<string>>();
  for (const [key, signatures] of all.flatMap((m) => [...m])) {
    together.set(key, new Set([...(together.get(key) ?? []), ...signatures]));
  }
  return together;
}
