/** Tasks from other agents: each becomes a labelled issue, which the daemon builds like any other. */
import {
  type Durability,
  type FenceToken,
  type IdempotencyKey,
  idempotencyKey,
} from "../../../shared/kernel/durability";
import type { AdapterError } from "../../../shared/kernel/ports";
import { err, ok, type Result } from "../../../shared/kernel/result";
import type { RunSummary } from "../../../shared/kernel/run-summary";
import {
  type A2ARequest,
  type A2ATask,
  type A2ATaskView,
  issueOf,
  MAX_OPEN_TASKS,
  type OpenIssue,
  requestProblem,
  viewTask,
} from "../domain/a2a-task";
import type { DaemonGithubWriter } from "../ports";

export const A2A_STREAM = "a2a:tasks";
const ACCEPTED = "a2a.accepted";
const CANCELED = "a2a.canceled";

/** An error of the A2A protocol, with its JSON-RPC code. */
export interface A2AFault {
  readonly code: number;
  readonly message: string;
}
export type A2AAnswer = Result<A2ATaskView, A2AFault>;

export interface A2ATaskPorts {
  readonly journal: Durability["journal"];
  readonly now: () => number;
  /** The most that one run may cost. */
  readonly runLimitUsd: number;
  /** Lets one caller at a time write to `stream`. */
  readonly lease: <T>(
    stream: string,
    act: (fence: FenceToken) => Promise<Result<T, AdapterError>>,
  ) => Promise<Result<T, AdapterError>>;
  /** The label that hands an issue to the daemon. */
  readonly watchLabel: () => Promise<Result<string, AdapterError>>;
  readonly openIssues: () => Promise<Result<readonly OpenIssue[], AdapterError>>;
  /** The open issue that already asks for the same, if any. */
  readonly duplicateOf: (title: string) => Promise<Result<number | null, AdapterError>>;
  readonly writer: Pick<DaemonGithubWriter, "createPatrolIssue" | "closeIssue">;
  readonly runs: () => Promise<readonly RunSummary[]>;
  /** Lets the daemon look at GitHub now. */
  readonly wake: (issue: number) => Promise<Result<boolean, AdapterError>>;
}

const fault = (code: number, message: string): Result<never, A2AFault> => err({ code, message });
const broken = (e: { readonly message: string }) => fault(-32603, e.message);
const unknown = (id: string) => fault(-32001, `Task not found: ${id}`);
const REFUSED = -32000;
const INVALID = -32602;

async function readTasks(
  ports: A2ATaskPorts,
): Promise<Result<ReadonlyMap<string, A2ATask>, AdapterError>> {
  const entries = await ports.journal.read(A2A_STREAM);
  if (!entries.ok) return err({ kind: "failed", message: entries.error.message });
  const tasks = new Map<string, A2ATask>();
  for (const { type, at, data } of entries.value) {
    const id = String(data.id);
    const known = tasks.get(id);
    if (type === ACCEPTED) {
      const { issue, text, createdAt } = data;
      tasks.set(id, {
        id,
        issue: Number(issue),
        text: String(text),
        createdAt: String(createdAt),
      });
    } else if (type === CANCELED && known) tasks.set(id, { ...known, canceledAt: at });
  }
  return ok(tasks);
}

interface World {
  readonly tasks: ReadonlyMap<string, A2ATask>;
  readonly open: readonly OpenIssue[];
  readonly watchLabel: string;
}

async function look(ports: A2ATaskPorts): Promise<Result<World, AdapterError>> {
  const [tasks, open, label] = await Promise.all([
    readTasks(ports),
    ports.openIssues(),
    ports.watchLabel(),
  ]);
  if (!tasks.ok) return tasks;
  if (!open.ok) return open;
  if (!label.ok) return label;
  return ok({ tasks: tasks.value, open: open.value, watchLabel: label.value });
}

async function view(ports: A2ATaskPorts, world: World, task: A2ATask): Promise<A2ATaskView> {
  const issue = world.open.find((i) => i.number === task.issue);
  return viewTask(task, issue, await ports.runs(), world.watchLabel);
}

const note = async (
  ports: A2ATaskPorts,
  fence: FenceToken,
  type: string,
  data: Readonly<Record<string, unknown>>,
): Promise<Result<void, AdapterError>> => {
  const at = new Date(ports.now()).toISOString();
  const wrote = await ports.journal.append(fence, { type, at, data });
  return wrote.ok ? ok(undefined) : err({ kind: "failed", message: wrote.error.message });
};

/** Why no issue may be filed for the task now, or null. */
async function refusal(
  ports: A2ATaskPorts,
  { tasks, open }: World,
  title: string,
): Promise<Result<string | null, AdapterError>> {
  const theirs = new Set([...tasks.values()].map((t) => t.issue));
  const waiting = open.filter((i) => theirs.has(i.number)).length;
  if (waiting >= MAX_OPEN_TASKS) return ok(`${waiting} tasks of other agents are still open`);
  const twin = await ports.duplicateOf(title);
  if (!twin.ok) return twin;
  return ok(twin.value === null ? null : `issue #${twin.value} already asks for this`);
}

async function file(
  ports: A2ATaskPorts,
  fence: FenceToken,
  request: A2ARequest,
  watchLabel: string,
): Promise<Result<A2ATask, AdapterError>> {
  const createdAt = new Date(ports.now()).toISOString();
  const key: IdempotencyKey = idempotencyKey("a2a-task", request.id);
  const wanted = { ...issueOf(request), labels: [watchLabel] };
  const made = await ports.writer.createPatrolIssue(fence, key, wanted);
  if (!made.ok) return made;
  const { issue } = made.value;
  if (issue <= 0) return err({ kind: "failed", message: "GitHub did not say which issue it made" });
  const task: A2ATask = { id: request.id, issue, text: request.text, createdAt };
  const noted = await note(ports, fence, ACCEPTED, { ...task });
  return noted.ok ? ok(task) : noted;
}

/** The known task, or a new one with its issue. */
async function takeOn(
  ports: A2ATaskPorts,
  fence: FenceToken,
  world: World,
  request: A2ARequest,
): Promise<Result<A2AAnswer, AdapterError>> {
  const known = world.tasks.get(request.id);
  if (known && known.text !== request.text)
    return ok(fault(INVALID, `task ${request.id} exists already and asks for something else`));
  if (known) return ok(ok(await view(ports, world, known)));
  const { title } = issueOf(request);
  const refused = await refusal(ports, world, title);
  if (!refused.ok) return refused;
  if (refused.value !== null) return ok(fault(REFUSED, refused.value));
  const { watchLabel } = world;
  const filed = await file(ports, fence, request, watchLabel);
  if (!filed.ok) return filed;
  // Without a wake the daemon still finds the issue at its next poll.
  await ports.wake(filed.value.issue);
  const issue = { number: filed.value.issue, title, labels: [watchLabel] };
  return ok(ok(viewTask(filed.value, issue, [], watchLabel)));
}

const underLease = async (
  ports: A2ATaskPorts,
  act: (fence: FenceToken, world: World) => Promise<Result<A2AAnswer, AdapterError>>,
): Promise<A2AAnswer> => {
  const answer = await ports.lease(A2A_STREAM, async (fence) => {
    const world = await look(ports);
    return world.ok ? act(fence, world.value) : world;
  });
  return answer.ok ? answer.value : broken(answer.error);
};

/** Takes a task on. The same id again is the same task, so a caller may safely send it twice. */
export async function acceptTask(ports: A2ATaskPorts, request: A2ARequest): Promise<A2AAnswer> {
  const problem = requestProblem(request, ports.runLimitUsd);
  if (problem !== null) return fault(INVALID, problem);
  return underLease(ports, (fence, world) => takeOn(ports, fence, world, request));
}

export async function showTask(ports: A2ATaskPorts, id: string): Promise<A2AAnswer> {
  const known = await readTasks(ports);
  if (!known.ok) return broken(known.error);
  const task = known.value.get(id);
  if (!task) return unknown(id);
  const world = await look(ports);
  return world.ok ? ok(await view(ports, world.value, task)) : broken(world.error);
}

async function withdraw(
  ports: A2ATaskPorts,
  fence: FenceToken,
  world: World,
  id: string,
): Promise<Result<A2AAnswer, AdapterError>> {
  const task = world.tasks.get(id);
  if (!task) return ok(unknown(id));
  const now = await view(ports, world, task);
  if (now.state === "canceled") return ok(ok(now));
  if (now.state !== "submitted") {
    const why = `Task ${id} cannot be canceled, it is ${now.state}: see issue #${task.issue}`;
    return ok(fault(-32002, why));
  }
  const key = idempotencyKey("a2a-cancel", id);
  const bye = "The agent that asked for this has canceled it.";
  const closed = await ports.writer.closeIssue(fence, key, task.issue, bye);
  if (!closed.ok) return closed;
  const noted = await note(ports, fence, CANCELED, { id });
  if (!noted.ok) return noted;
  const canceledAt = new Date(ports.now()).toISOString();
  return ok(ok(viewTask({ ...task, canceledAt }, undefined, [], world.watchLabel)));
}

/** Withdraws a task that no run has begun. A run that has begun is only stopped by a person. */
export const cancelTask = (ports: A2ATaskPorts, id: string): Promise<A2AAnswer> =>
  underLease(ports, (fence, world) => withdraw(ports, fence, world, id));
