/** What another agent's task is to this factory: one labelled GitHub issue and its runs (F1: pure). */
import type { RunSummary } from "../../../shared/kernel/run-summary";

export type A2ATaskState =
  "submitted" | "working" | "input-required" | "completed" | "canceled" | "failed";

/** What the journal knows about a task. Everything else is read from GitHub and from the runs. */
export interface A2ATask {
  readonly id: string;
  readonly issue: number;
  readonly text: string;
  readonly createdAt: string;
  readonly canceledAt?: string;
}

export interface A2AArtifact {
  readonly name: string;
  readonly mimeType: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** A task as the protocol shows it. */
export interface A2ATaskView {
  readonly id: string;
  readonly skill: typeof PIPELINE_SKILL;
  readonly state: A2ATaskState;
  readonly message: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly inputText: string;
  readonly artifacts: readonly A2AArtifact[];
}

export interface OpenIssue {
  readonly number: number;
  readonly title: string;
  readonly labels: readonly string[];
}

export interface A2ARequest {
  readonly id: string;
  readonly text: string;
  readonly budgetUsd?: number;
}

export const PIPELINE_SKILL = "autonomous-pipeline";
/** Other agents may not flood the queue: no new task while this many of theirs are open. */
export const MAX_OPEN_TASKS = 10;
const MAX_TEXT = 20_000;
const MAX_TITLE = 100;
const TASK_ID = /^[\w.:-]{1,128}$/;

/** Why the request cannot be a task, or null. */
export function requestProblem(request: A2ARequest, runLimitUsd: number): string | null {
  const { id, text, budgetUsd } = request;
  if (!TASK_ID.test(id)) return "a task id has 1 to 128 letters, digits and . _ : -";
  if (text.trim() === "") return "the message has no text that says what to build";
  if (text.length > MAX_TEXT) return `the message is longer than ${MAX_TEXT} characters`;
  if (budgetUsd === undefined || budgetUsd >= runLimitUsd) return null;
  return `a run may cost up to $${runLimitUsd}, which is more than the $${budgetUsd} allowed for it`;
}

/** The issue that asks for the task: its first line is the title. */
export function issueOf({ id, text }: A2ARequest): {
  readonly title: string;
  readonly body: string;
} {
  const first = text.trim().split("\n", 1)[0] ?? "";
  const title = first.replace(/^[#\s]+/, "").trim() || `Task ${id}`;
  return {
    title: title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE - 1).trimEnd()}…` : title,
    body: `${text.trim()}\n\n---\nAnother agent asked for this over A2A (task \`${id}\`).`,
  };
}

interface Told {
  readonly state: A2ATaskState;
  readonly message: string;
}

const waits: Told = { state: "submitted", message: "It waits for a free worker." };
const works: Told = { state: "working", message: "A run is building it." };

/** Without a run on record only the issue can tell. */
function fromIssue(issue: OpenIssue | undefined, watchLabel: string): Told {
  if (issue?.labels.includes(watchLabel)) return waits;
  const why = issue ? `lost its label "${watchLabel}"` : "was closed";
  return { state: "canceled", message: `Its issue ${why} before a run began.` };
}

function fromRun(run: RunSummary, willRetry: boolean): Told {
  if (run.status === "success") {
    return {
      state: "completed",
      message: run.merged ? "Its pull request is merged." : "Its pull request is ready.",
    };
  }
  if (run.status === "waiting") {
    const stage = run.lastStage ? ` at the stage ${run.lastStage}` : "";
    return { state: "input-required", message: `The run waits for a person${stage}.` };
  }
  if (run.status === "running" || willRetry) return works;
  const stage = run.lastStage ? ` after the stage ${run.lastStage}` : "";
  return { state: "failed", message: `The last run stopped${stage}, and no retry is left.` };
}

/**
 * Where a task stands. After the last failed run the daemon takes the watch label off, so an issue
 * that still has it will be tried again.
 */
export function viewTask(
  task: A2ATask,
  issue: OpenIssue | undefined,
  runs: readonly RunSummary[],
  watchLabel: string,
): A2ATaskView {
  // The history holds the runs of every repository on this machine, so older ones are not ours.
  const run = runs.findLast(
    (r) => r.issue === String(task.issue) && Date.parse(r.startedAt) >= Date.parse(task.createdAt),
  );
  const { canceledAt } = task;
  const withdrawn: Told = { state: "canceled", message: "It was canceled before a run began." };
  const now = () =>
    run ? fromRun(run, issue?.labels.includes(watchLabel) ?? false) : fromIssue(issue, watchLabel);
  const told = canceledAt ? withdrawn : now();
  const pull = run?.prUrl ? [{ name: "pull-request", data: { url: run.prUrl } }] : [];
  const artifacts = [{ name: "issue", data: { number: task.issue } }, ...pull];
  return {
    id: task.id,
    skill: PIPELINE_SKILL,
    ...told,
    createdAt: task.createdAt,
    updatedAt: canceledAt ?? run?.lastTs ?? task.createdAt,
    inputText: task.text,
    artifacts: artifacts.map((a) => ({ mimeType: "application/json", ...a })),
  };
}
