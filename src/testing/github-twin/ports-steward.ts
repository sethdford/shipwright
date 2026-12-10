import { idempotencyMarker } from "../../adapters/github/gh-github-writer";
import type {
  CheckRun,
  PullSnapshot,
  StewardReader,
  StewardWriter,
  WriteOutcome,
} from "../../contexts/delivery";
import type { ClosedPulls, HoldoutSource, MergedPull, PullFiles } from "../../contexts/quality";
import type { IdempotencyKey } from "../../shared/kernel/durability";
import type { AdapterError } from "../../shared/kernel/ports";
import { ok, type Result } from "../../shared/kernel/result";
import {
  notFound,
  STATUS_MAP,
  toCheckRun,
  toPrComments,
  toPullCommit,
  toPullRecord,
} from "./ports-convert";
import type { GithubTwinStore } from "./store";

export function makeStewardReader(store: GithubTwinStore): StewardReader {
  return {
    self: async () => ok(store.login),
    pull: async (pr): Promise<Result<PullSnapshot, AdapterError>> => {
      const p = store.getPull(pr);
      if (!p) return notFound(`PR #${pr}`);
      return ok({
        number: p.number,
        state: p.state,
        headSha: p.headSha,
        baseSha: p.baseSha,
        headRef: p.headRef,
        crossRepository: p.crossRepository,
      });
    },
    checkRuns: async (sha) => {
      const checks = store.listCheckRuns(sha).map(toCheckRun);
      const statuses: CheckRun[] = store.listCommitStatuses(sha).map((s) => ({
        name: s.context,
        jobId: null,
        app: "status",
        ...STATUS_MAP[s.state],
      }));
      return ok([...checks, ...statuses]);
    },
    permission: async (login) => ok(store.getPermission(login)),
    jobLog: async (jobId) => {
      const run = store.getCheckRun(jobId);
      return run ? ok(run.log) : notFound(`job ${jobId}`);
    },
    comments: async (pr) => {
      const p = store.getPull(pr);
      return p ? ok(toPrComments(p)) : notFound(`PR #${pr}`);
    },
  };
}

function replyInlineOnce(
  store: GithubTwinStore,
  key: IdempotencyKey,
  pr: number,
  threadId: number,
  body: string,
): Result<WriteOutcome, AdapterError> {
  const pull = store.getPull(pr);
  if (!pull) return notFound(`PR #${pr}`);
  const marker = idempotencyMarker(key);
  if (pull.inlineComments.some((c) => c.author === store.login && c.body.includes(marker))) {
    return ok("unchanged");
  }
  const root = pull.inlineComments.find((c) => c.id === threadId);
  store.addInlineComment(pr, {
    body: `${body}\n\n${marker}`,
    path: root?.path ?? "",
    line: root?.line ?? null,
    inReplyTo: threadId,
  });
  return ok("done");
}

function commentPullOnce(
  store: GithubTwinStore,
  key: IdempotencyKey,
  pr: number,
  body: string,
): Result<WriteOutcome, AdapterError> {
  const pull = store.getPull(pr);
  if (!pull) return notFound(`PR #${pr}`);
  const marker = idempotencyMarker(key);
  if (pull.comments.some((c) => c.author === store.login && c.body.includes(marker))) {
    return ok("unchanged");
  }
  store.commentOnIssue(pr, { body: `${body}\n\n${marker}` });
  return ok("done");
}

export function makeStewardWriter(store: GithubTwinStore): StewardWriter {
  return {
    replyToReviewComment: async (_fence, key, pr, threadId, body) =>
      replyInlineOnce(store, key, pr, threadId, body),
    commentOnPull: async (_fence, key, pr, body) => commentPullOnce(store, key, pr, body),
    rerunJob: async (_fence, _key, jobId) => {
      const run = store.getCheckRun(jobId);
      if (!run) return notFound(`job ${jobId}`);
      if (run.status !== "completed") return ok("unchanged");
      store.rerunJob(jobId);
      return ok("done");
    },
    pushCommit: async (_fence, _key, _repoDir, branch, sha) => {
      if (store.getBranchHead(branch) === sha) return ok("unchanged");
      store.setBranchHead(branch, sha);
      return ok("done");
    },
  };
}

export function makeClosedPulls(store: GithubTwinStore): ClosedPulls {
  return {
    closedSince: async (sinceMs) => {
      const pulls = store
        .listPulls("closed")
        .map(toPullRecord)
        .filter((p) => p.closedAtMs !== null && p.closedAtMs >= sinceMs);
      return ok({ pulls, truncated: false });
    },
    commits: async (pr) => {
      const p = store.getPull(pr);
      return p ? ok(p.commits.map(toPullCommit)) : notFound(`PR #${pr}`);
    },
  };
}

export function makePullFiles(store: GithubTwinStore): PullFiles {
  return {
    files: async (pr) => {
      const p = store.getPull(pr);
      if (!p) return notFound(`PR #${pr}`);
      return ok(
        p.files.map((f) => ({
          path: f.filename,
          additions: f.additions,
          deletions: f.deletions,
        })),
      );
    },
  };
}

export function makeHoldoutSource(store: GithubTwinStore): HoldoutSource {
  return {
    mergedSince: async (sinceMs, max) => {
      const merged: MergedPull[] = store
        .listPulls("closed")
        .filter((p) => p.state === "merged" && p.mergeSha !== null)
        .filter((p) => (p.mergedAt ? Date.parse(p.mergedAt) >= sinceMs : false))
        .sort((a, b) => Date.parse(b.mergedAt ?? "") - Date.parse(a.mergedAt ?? ""))
        .slice(0, max)
        .map((p) => ({
          number: p.number,
          title: p.title,
          body: p.body,
          author: p.author,
          mergedAtMs: Date.parse(p.mergedAt ?? "") || 0,
          baseSha: p.baseSha,
          mergeSha: p.mergeSha as string,
          files: p.files.map((f) => f.filename),
        }));
      return ok(merged);
    },
    commitsSince: async () => ok([]),
    issue: async (num) => {
      const i = store.getIssue(num);
      return i
        ? ok({ title: i.title, body: i.body, createdAt: i.createdAt })
        : notFound(`issue #${num}`);
    },
    diff: async (base, head) => {
      const patch = store.getDiff(base, head);
      return patch === undefined ? notFound(`diff ${base}..${head}`) : ok(patch);
    },
  };
}
