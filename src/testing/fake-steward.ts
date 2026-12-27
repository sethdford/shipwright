import type {
  CheckRun,
  PrComment,
  PullSnapshot,
  StewardPorts,
  WriteOutcome,
} from "../contexts/delivery";
import type { Durability, FenceToken, IdempotencyKey } from "../shared/kernel/durability";
import type { AdapterError } from "../shared/kernel/ports";
import { err, ok, type Result } from "../shared/kernel/result";
import { createInMemoryDurability } from "./in-memory-durability";

export const HEAD_SHA = "a".repeat(40);
export const BASE_SHA = "b".repeat(40);

export interface FakeStewardScript {
  readonly self?: string;
  readonly pull?: Partial<PullSnapshot>;
  /** Check runs per commit sha (missing sha: none). */
  readonly checkRuns?: Readonly<Record<string, readonly CheckRun[]>>;
  /** The newest commits of the base branch, whatever its name. */
  readonly recentCommits?: readonly string[];
  /** Job logs per job id (missing: a not_found error). */
  readonly logs?: Readonly<Record<number, string>>;
  readonly comments?: readonly PrComment[];
  /** Repository permission per lowercase login (missing: "write"). */
  readonly permissions?: Readonly<Record<string, string>>;
  readonly patch?: string;
  /** Names of reader or writer methods that fail with this error. */
  readonly failing?: Readonly<Record<string, AdapterError>>;
  /** Optional shared durability store (defaults to a fresh in-memory store). */
  readonly durability?: Durability;
}

export interface RecordedWrite {
  readonly method: string;
  readonly fence: FenceToken;
  readonly key: IdempotencyKey;
  readonly args: readonly unknown[];
}

/** Scripted StewardPorts: reads answer from the script; writes verify the fence and reconcile by key. */
export class FakeSteward {
  readonly writes: RecordedWrite[] = [];
  readonly logsRead: number[] = [];
  readonly diffs: { base: string; head: string | undefined }[] = [];
  readonly permissionsAsked: string[] = [];
  readonly durability: Durability;

  constructor(private readonly s: FakeStewardScript = {}) {
    this.durability = s.durability ?? createInMemoryDurability(() => Date.now());
  }

  ports(): StewardPorts {
    return {
      reader: this.reader(),
      writer: this.writer(),
      change: this.change(),
      queue: this.durability.queue,
    };
  }

  private fail(method: string): Result<never, AdapterError> | null {
    const e = this.s.failing?.[method];
    return e ? err(e) : null;
  }

  private reader(): StewardPorts["reader"] {
    return {
      self: async () => this.fail("self") ?? ok(this.s.self ?? "shipwright-bot"),
      pull: async (pr) =>
        this.fail("pull") ??
        ok({
          number: pr,
          state: "open",
          headSha: HEAD_SHA,
          baseSha: BASE_SHA,
          headRef: "feat/x",
          crossRepository: false,
          ...this.s.pull,
        }),
      recentCommits: async () => this.fail("recentCommits") ?? ok(this.s.recentCommits ?? []),
      checkRuns: async (sha) =>
        this.fail(`checkRuns:${sha}`) ??
        this.fail("checkRuns") ??
        ok(this.s.checkRuns?.[sha] ?? []),
      jobLog: async (jobId) => {
        this.logsRead.push(jobId);
        const log = this.s.logs?.[jobId];
        return log === undefined ? err({ kind: "not_found", message: `no log ${jobId}` }) : ok(log);
      },
      comments: async () => this.fail("comments") ?? ok(this.s.comments ?? []),
      permission: async (login) => {
        this.permissionsAsked.push(login);
        return this.fail("permission") ?? ok(this.s.permissions?.[login] ?? "write");
      },
    };
  }

  private async write(
    method: string,
    fence: FenceToken,
    key: IdempotencyKey,
    args: unknown[],
  ): Promise<Result<WriteOutcome, AdapterError>> {
    const failed = this.fail(method);
    if (failed) return failed;
    const begun = await this.durability.sideEffects.begin(fence, key);
    if (!begun.ok) {
      return err({ kind: "failed", message: `${begun.error.kind}: ${begun.error.message}` });
    }
    this.writes.push({ method, fence, key, args });
    if (begun.value.state === "done") return ok<WriteOutcome>("unchanged");
    const done = await this.durability.sideEffects.finish(fence, key, { method });
    if (!done.ok) {
      return err({ kind: "failed", message: `${done.error.kind}: ${done.error.message}` });
    }
    return ok<WriteOutcome>("done");
  }

  private writer(): StewardPorts["writer"] {
    return {
      replyToReviewComment: (fence, key, pr, threadId, body) =>
        this.write("replyToReviewComment", fence, key, [pr, threadId, body]),
      commentOnPull: (fence, key, pr, body) => this.write("commentOnPull", fence, key, [pr, body]),
      rerunJob: (fence, key, jobId) => this.write("rerunJob", fence, key, [jobId]),
      pushCommit: (fence, key, repoDir, branch, sha) =>
        this.write("pushCommit", fence, key, [repoDir, branch, sha]),
    };
  }

  private change(): StewardPorts["change"] {
    return {
      diff: async (base, head) => {
        this.diffs.push({ base, head });
        return this.fail("diff") ?? ok({ patch: this.s.patch ?? "" });
      },
    };
  }
}
