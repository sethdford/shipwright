/** The names of issues for a reader who sees the runs of several repositories at once. Pure (F1). */
import type { RunEvent } from "../../../shared/kernel/run-history";
import { type IssueRef, issueRef } from "../../../shared/kernel/run-signals";
import type { DaemonJobRecord } from "./status-types";

interface Start {
  readonly at: number;
  readonly repo: string;
}

/**
 * The repository that each event is about. A run says it once, at its start; its later events carry
 * its id. A daemon of one repository never says it: its job is the run that starts after it.
 */
class Repos {
  private readonly ofRun = new Map<string, string>();
  private readonly starts = new Map<string, Start[]>();
  private readonly all = new Set<string>();

  constructor(events: readonly RunEvent[], queued: readonly IssueRef[]) {
    for (const ref of queued) if (typeof ref === "string") this.all.add(repoIn(ref));
    for (const { type, issue, run_id: id, repo, ts_epoch: at } of events) {
      if (!repo) continue;
      this.all.add(repo);
      if (id) this.ofRun.set(id, repo);
      if (type !== "pipeline.started") continue;
      const key = String(issue);
      this.starts.set(key, [...(this.starts.get(key) ?? []), { at, repo }]);
    }
  }

  get several(): boolean {
    return this.all.size > 1;
  }

  ofEvent({ type, issue, repo, run_id: id, ts_epoch: at }: RunEvent): string | undefined {
    const known = repo ?? this.ofRun.get(id ?? "");
    return known ?? this.nearest(String(issue), at, type === "daemon.reap");
  }

  /** The repository of the run that started next, or of the last one when the job has ended. */
  nearest(issue: string, at: number, ended = false): string | undefined {
    const starts = this.starts.get(issue) ?? [];
    const before = starts.findLast((start) => start.at <= at);
    const after = starts.find((start) => start.at >= at);
    return (ended ? (before ?? after) : (after ?? before))?.repo;
  }
}

const repoIn = (ref: string): string => ref.slice(0, ref.lastIndexOf("#"));
const numberIn = (ref: IssueRef): number => Number(String(ref).split("#").at(-1));

export interface NamedHistory {
  readonly events: readonly RunEvent[];
  readonly ofJob: (job: DaemonJobRecord) => IssueRef;
  readonly ofQueued: (ref: IssueRef) => IssueRef;
}

/**
 * The history with an unmistakable `issue` in each event: `acme/calc#5`. Where only one repository
 * is at work the number is enough, and stays as it is.
 */
export function nameIssues(
  events: readonly RunEvent[],
  queued: readonly IssueRef[] = [],
): NamedHistory {
  const repos = new Repos(events, queued);
  if (!repos.several) return { events, ofJob: ({ issue }) => issue, ofQueued: numberIn };
  return {
    events: events.map((event) => {
      if (event.issue === undefined) return event;
      return { ...event, issue: issueRef(event.issue, repos.ofEvent(event)) };
    }),
    ofJob: ({ issue, repo, started_at: at }) =>
      issueRef(issue, repo ?? repos.nearest(String(issue), Date.parse(at ?? "") / 1000)),
    ofQueued: (ref) => ref,
  };
}
