/** Another agent hands this factory two tasks over A2A: one to follow, and one that it cancels. */
import { until, withDashboard } from "./dashboard";
import { FEATURES, issueFor } from "./engineer";
import type { Evidence } from "./evidence";
import { shipped } from "./rules";
import type { World } from "./world";

const FOLLOWED = "followed-1";
const CANCELED = "canceled-1";
const SOON_MS = 25_000;

interface Task {
  readonly state?: string;
  readonly artifacts?: readonly { readonly name: string }[];
}

const textFor = (name: string): string =>
  FEATURES.filter((f) => f.name === name)
    .map(issueFor)
    .map(({ title, body }) => `${title}\n\n${body}`)
    .join("");

async function client(w: World, base: string, ...args: string[]): Promise<Record<string, unknown>> {
  const [sub = "", ...rest] = args;
  const run = w.shipwright("a2a", sub, base, "--allow-loopback", ...rest);
  const [said, wrong] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  if ((await run.exited) === 0) return JSON.parse(said);
  throw new Error(`a2a ${sub}: ${wrong.trim()}`);
}

const stateIn = (answer: Record<string, unknown>) => (answer.result as Task | undefined)?.state;

async function twoTasks(w: World, base: string): Promise<readonly string[]> {
  const first = ["--task-id", FOLLOWED, "--text", textFor("reaches")];
  const second = ["--task-id", CANCELED, "--text", textFor("below")];
  w.github.store.createLabel("shipwright");
  const following = client(w, base, "stream", ...first);
  // The only worker is busy with the first task, so the second one waits.
  const begun = until(() => w.calls.length > 0, SOON_MS);
  if (!(await Promise.race([begun, following.then(() => begun)])))
    return [`nothing had started ${SOON_MS / 1000} s after the task was sent`];
  const sent = stateIn(await client(w, base, "send", ...second));
  const again = stateIn(await client(w, base, "send", ...second));
  const canceled = stateIn(await client(w, base, "cancel", "--task-id", CANCELED));
  const events = ((await following).events ?? []) as { data: { result: Task } }[];
  const states = events.map((e) => e.data.result.state);
  const last = events.at(-1)?.data.result;
  const problems: string[] = [];
  if (sent !== "submitted" || again !== "submitted") problems.push(`sent: ${sent}, ${again}`);
  if (canceled !== "canceled") problems.push(`the second task is ${canceled}, not canceled`);
  if (!states.includes("working") || last?.state !== "completed")
    problems.push(`the first task went ${states.join(", ")}`);
  // In A2A 1.0 what a task made comes in events of its own, before the last state.
  if (!events.some((e) => e.data.result.artifacts?.some((a) => a.name === "pull-request")))
    problems.push("the caller was not told the pull request");
  return problems;
}

export const askOverA2A = (w: World, over: () => boolean): Promise<readonly string[]> =>
  withDashboard(w, over, (base) => twoTasks(w, base).catch((e: Error) => [e.message]));

export const bothTasksEnded = (w: World): boolean => {
  const [built, withdrawn] = w.github.store
    .listIssues({ state: "all" })
    .toSorted((a, b) => a.number - b.number);
  return Boolean(built?.labels.includes("pipeline/complete")) && withdrawn?.state === "closed";
};

/** The first task is merged like any issue; nothing was built for the second. */
export function askedOverA2A(e: Evidence): readonly string[] {
  const [built, withdrawn, ...more] = e.issues.toSorted((a, b) => a.number - b.number);
  const problems = [...shipped({ ...e, issues: built ? [built] : [] })];
  if (more.length > 0) problems.push(`two tasks became ${e.issues.length} issues`);
  if (withdrawn?.state !== "closed") problems.push("the canceled task is still open");
  if (e.pulls.length !== 1) problems.push(`${e.pulls.length} pull requests for one task`);
  return problems;
}
