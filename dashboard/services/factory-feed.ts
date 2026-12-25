import type { DaemonEvent } from "../types/index.js";
import type { IssueRef } from "./issue-ref.js";

/** What `shipwright dashboard feed` prints: the runs as every other shipwright command sees them. */
export interface FactoryFeed {
  /** Null when no daemon of this version ever ran here. */
  readonly daemon: Record<string, unknown> | null;
  readonly costs: {
    readonly total_usd: number;
    readonly today_usd: number;
    readonly by_issue: Readonly<Record<string, number>>;
  };
  readonly daily_budget_usd: number | null;
  readonly usage_limit: DaemonEvent | null;
  readonly events: readonly DaemonEvent[];
  /** Absent in the answer of an older shipwright. */
  readonly waiting?: readonly WaitingRun[];
  readonly memory?: MemoryView;
  /** What the router decided for each run, and how the run ended. The oldest first. */
  readonly routing?: readonly Record<string, unknown>[];
  /** The merge verifier's model; null before `shipwright verify train`. */
  readonly verifier_model?: unknown;
}

/** What shipwright remembers about the repository that the dashboard was started in. */
export interface MemoryView {
  readonly patterns: readonly object[];
  readonly decisions: readonly object[];
  readonly learnings: readonly object[];
}

/** A run that waits for a person, and since when. */
export interface WaitingRun {
  readonly issue: IssueRef;
  readonly title: string;
  readonly stage: string;
  readonly requested_at: string;
}

export interface FeedReader {
  /** The newest answer, or null before the first one. Asks for a newer one when it has aged. */
  latest(): FactoryFeed | null;
  /** Resolves when an answer asked for after this call is in, or has failed. */
  refresh(): Promise<void>;
}

const MAX_AGE_MS = 3000;

function isFeed(value: unknown): value is FactoryFeed {
  const feed = value as Partial<FactoryFeed> | null;
  return Array.isArray(feed?.events) && typeof feed?.costs?.total_usd === "number";
}

function parseFeed(text: string): FactoryFeed {
  const value: unknown = JSON.parse(text);
  if (!isFeed(value)) throw new Error("the answer is not a feed");
  return value;
}

/** Keeps the last good answer, so one failed read never empties the page. */
export function createFeedReader(opts: {
  load: () => Promise<string>;
  report: (problem: string) => void;
  now?: () => number;
}): FeedReader {
  const now = opts.now ?? Date.now;
  let feed: FactoryFeed | null = null;
  let endedAt = Number.NEGATIVE_INFINITY;
  let problem = "";
  let running: Promise<void> | null = null;

  const read = async () => {
    try {
      feed = parseFeed(await opts.load());
      problem = "";
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text !== problem) opts.report(text);
      problem = text;
    }
    endedAt = now();
  };
  const start = () => {
    running ??= read().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    latest: () => {
      if (now() - endedAt > MAX_AGE_MS) void start();
      return feed;
    },
    refresh: async () => {
      await running;
      await start();
    },
  };
}
