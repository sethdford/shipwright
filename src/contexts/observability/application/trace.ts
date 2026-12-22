/** Application use case for `shipwright trace`. */
import {
  filterEventsForIssue,
  linkedPullRequests,
  renderTraceHelp,
  renderTraceList,
  renderTraceShow,
  summarizeTraceRuns,
  type TraceEventRecord,
  type TraceIssueMeta,
  type TracePrMeta,
} from "../domain/trace";

export interface TraceStore {
  hasEventsFile(): Promise<boolean>;
  readEvents(): Promise<readonly TraceEventRecord[]>;
  fetchIssue(issueNumber: string): Promise<TraceIssueMeta>;
  fetchPullRequests(issueNumber: string): Promise<readonly TracePrMeta[]>;
  findCommitsForIssue(issueNumber: string): Promise<readonly string[]>;
  findCommitDetails(sha: string): Promise<string | null>;
}

export interface TraceIO {
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

async function handleShowOrExport(
  issueRaw: string | undefined,
  asJson: boolean,
  store: TraceStore,
  io: TraceIO,
): Promise<number> {
  const issue = issueRaw?.replace(/^#/, "").trim();
  if (!issue) {
    io.err("Error: Issue number required");
    return 1;
  }
  const [meta, prs, commits, events] = await Promise.all([
    store.fetchIssue(issue),
    store.fetchPullRequests(issue),
    store.findCommitsForIssue(issue),
    store.readEvents(),
  ]);
  const issueEvents = filterEventsForIssue(events, issue);
  const deployments = issueEvents.filter((e) => (e.type ?? "").includes("deploy"));
  const pullRequests = linkedPullRequests(prs, issueEvents);
  const bundle = { issue: meta, events: issueEvents, commits, pullRequests, deployments };
  io.out(asJson ? JSON.stringify(bundle, null, 2) : renderTraceShow(bundle));
  return 0;
}

async function handleSearch(
  args: readonly string[],
  store: TraceStore,
  io: TraceIO,
): Promise<number> {
  const idx = args.indexOf("--commit");
  if (idx === -1) {
    io.err("Usage: shipwright trace search --commit <sha>");
    return 1;
  }
  const sha = args[idx + 1]?.trim();
  if (!sha) {
    io.err("Error: commit SHA required. Usage: shipwright trace search --commit <sha>");
    return 1;
  }
  const detail = await store.findCommitDetails(sha);
  io.out(detail ?? `No matching trace found for commit ${sha}`);
  return 0;
}

export async function runTrace(
  args: readonly string[],
  store: TraceStore,
  io: TraceIO,
): Promise<number> {
  const sub = args[0] ?? "help";
  if (sub === "help" || sub === "--help" || sub === "-h") {
    io.out(renderTraceHelp());
    return 0;
  }
  if (sub === "show") return handleShowOrExport(args[1], false, store, io);
  if (sub === "export") return handleShowOrExport(args[1], true, store, io);
  if (sub === "list") {
    if (!(await store.hasEventsFile())) {
      io.err("No events log found");
      return 1;
    }
    const runs = summarizeTraceRuns(await store.readEvents());
    io.out(renderTraceList(runs));
    return 0;
  }
  if (sub === "search") return handleSearch(args.slice(1), store, io);
  io.err(`Unknown command: ${sub}`);
  return 1;
}
