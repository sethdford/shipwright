/** What the pipeline and the daemon tell each other about one run, through the durability ports. */
import { markedLine } from "./marked-line";

/** Journal event with what the finished stages learned, such as `prUrl`. */
export const PIPELINE_FACTS_EVENT = "pipeline.facts";

/**
 * Sent next to a stage's approval, so that a daemon knows to start the waiting run again. Whoever
 * takes it starts the run: the daemon, or a person who types `pipeline resume`.
 */
export const goOnSignal = (stage: string): string => `go-on:${stage}`;

/**
 * The daemon's own journal and signals about its work on one issue. `repo` is for a daemon that
 * works next to those of other repositories (ADR-0079).
 */
export const issueRunId = (issue: number | string, repo?: string): string =>
  repo ? `issue-${issue}#${repo}` : `issue-${issue}`;

/** What a person calls it: `acme/calc#5` where several repositories are at work, else `#5`. */
export const issueName = ({ issue, repo }: { readonly issue?: unknown; readonly repo?: unknown }) =>
  `${repo ?? ""}#${issue ?? ""}`;

/** The same for programs: `5`, or `acme/calc#5` where several repositories are at work. */
export type IssueRef = number | string;

export const issueRef = (issue: IssueRef, repo?: string): IssueRef =>
  repo ? issueName({ issue, repo }) : issue;

/** Tells a run to stop, or the daemon when it is sent to `issueRunId`. Its payload may say why, as `reason`. */
export const CANCEL_SIGNAL = "cancel";

/** What a pipeline prints when a person stopped it: the daemon then does not start it again. */
export const stoppedByPerson = markedLine("⏹ Stopped by a person:");
