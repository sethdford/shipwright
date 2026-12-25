/** A person answers runs on the dashboard, and never opens a terminal. */
import { until, withDashboard } from "./dashboard";
import { goodEngineer, roleOf } from "./engineer";
import type { Evidence } from "./evidence";
import type { ModelCall, ModelTurn } from "./model-server";
import type { World } from "./world";

const WAIT_MS = 150_000;
const CHANGE = "Please say in a comment that multiply works for negative numbers too.";
const NOTED = "// Works for negative numbers too.";

/** Does what the issue asks, and adds the comment once the person has asked for it. */
export function changingEngineer(call: ModelCall): ModelTurn {
  if (roleOf(call.prompt) !== "build" || !call.prompt.includes(CHANGE)) return goodEngineer(call);
  const steps = [
    `printf '%s\\n' '${NOTED}' >> calc.ts`,
    "git add -A && git commit -qm 'docs: say what multiply takes'",
  ];
  const next = steps[call.results.length];
  return next ? { bash: next } : { text: "Added the comment. LOOP_COMPLETE" };
}

const post = (url: string, body: object = {}) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function said(answer: Response): Promise<readonly string[]> {
  return answer.ok ? [] : [`${answer.url} answered ${answer.status}: ${await answer.text()}`];
}

type Json = Readonly<Record<string, unknown>>;

interface Waiting {
  readonly issue: number;
  readonly stage: string;
}

async function waiting(base: string): Promise<Waiting | undefined> {
  const gates = await (await fetch(`${base}/api/approval-gates`)).json();
  return (gates as { pending: Waiting[] }).pending.find((run) => run.issue === 1);
}

/** Resolves with the stage where the run waits, once the dashboard shows that it does. */
async function whereItWaits(base: string): Promise<string> {
  await until(async () => (await waiting(base)) !== undefined, WAIT_MS);
  return (await waiting(base))?.stage ?? "";
}

/** What the Timeline page shows of the run while it waits: each stage it did, and the one that waits. */
async function timelineProblems(base: string): Promise<readonly string[]> {
  const runs = await (await fetch(`${base}/api/timeline?range=24`)).json();
  const { segments = [] } =
    (runs as { issue: number; segments: { stage: string; status: string }[] }[]).find(
      (run) => run.issue === 1,
    ) ?? {};
  const done = segments.filter((s) => s.status === "complete").map((s) => s.stage);
  const last = segments.at(-1);
  return [
    ...["intake", "build", "test"]
      .filter((stage) => !done.includes(stage))
      .map((stage) => `the timeline does not show that ${stage} was done`),
    ...(last?.stage === "merge" && last.status === "waiting"
      ? []
      : [`the timeline ends with ${last?.stage} ${last?.status}, not with merge waiting`]),
  ];
}

/** The Agents page shows the run at work, from the heartbeat that the run writes. */
async function agentProblems(base: string): Promise<readonly string[]> {
  const get = async () => (await fetch(`${base}/api/agents`)).json();
  const atWork = async () =>
    ((await get()) as { issue: number; stage: string; status: string }[]).some(
      (agent) => agent.issue === 1 && agent.stage === "build" && agent.status === "active",
    );
  return (await until(atWork, 20_000)) ? [] : ["the dashboard shows no agent at work"];
}

/** The run's page and the Quality page show what the run wrote down. */
async function detailProblems(base: string): Promise<readonly string[]> {
  const get = async (path: string) => (await fetch(`${base}/api/${path}`)).json();
  const [reasons, tests, printed, quality, control] = await Promise.all([
    get("pipeline/1/reasoning"),
    get("pipeline/1/quality"),
    get("artifacts/1/tests"),
    get("quality"),
    get("frontier/summary"),
  ]);
  const shown: readonly (readonly [string, boolean])[] = [
    ["why the router sized the run", reasons.reasoning.some((r: Json) => r.stage === "routing")],
    ["how many tests passed", tests.quality.tests_passing > 0],
    ["what the tests printed", /pass/.test(printed.content)],
    ["the router's decision", quality.router.decisions > 0],
    ["the sealed receipt", control.trust.verifiedReceipts > 0],
  ];
  return shown.filter(([, ok]) => !ok).map(([what]) => `the dashboard does not show ${what}`);
}

const builds = (w: World) => w.calls.filter(({ call }) => roleOf(call.prompt) === "build").length;

async function changeThenApprove(w: World, base: string): Promise<readonly string[]> {
  const first = await whereItWaits(base);
  if (first !== "merge") return [`the dashboard shows the run waiting at "${first}", not at merge`];
  const missing = [...(await timelineProblems(base)), ...(await detailProblems(base))];
  if (missing.length > 0) return missing;
  const before = builds(w);
  const asked = await said(
    await post(`${base}/api/frontier/hitl`, {
      ...{ action: "request_changes", issue: 1, reason: CHANGE },
    }),
  );
  if (asked.length > 0) return asked;
  if (!(await until(() => builds(w) > before, WAIT_MS))) return ["the change was never built"];
  const unseen = await agentProblems(base);
  if (unseen.length > 0) return unseen;
  await until(async () => (await waiting(base)) === undefined, WAIT_MS);
  const stage = await whereItWaits(base);
  const merged = w.github.store.listPulls("all").some((p) => p.state === "merged");
  if (merged) return ["the changed work was merged before the person saw it"];
  return said(await post(`${base}/api/approval-gates/1/approve`, { stage }));
}

export async function answerOnDashboard(w: World, over: () => boolean): Promise<readonly string[]> {
  const problems = await withDashboard(w, over, (base) => changeThenApprove(w, base));
  if (problems.length > 0) return problems;
  return w.git.read("main", "calc.ts")?.includes(NOTED) ? [] : ["the change is not on main"];
}

export const rejectOnDashboard = (w: World, over: () => boolean): Promise<readonly string[]> =>
  withDashboard(w, over, async (base) => {
    const stage = await whereItWaits(base);
    const reason = "We no longer need it";
    return said(await post(`${base}/api/approval-gates/1/reject`, { stage, reason }));
  });

/** Presses Abort in the middle of the build. */
export const abortOnDashboard = (w: World, over: () => boolean): Promise<readonly string[]> =>
  withDashboard(w, over, async (base) => {
    if (!(await until(() => builds(w) > 1, WAIT_MS))) return ["nothing was built"];
    return said(await post(`${base}/api/intervention/1/abort`));
  });

/** A comment on the issue says that a person stopped it. */
export const toldOfStop = (w: World): boolean =>
  w.github.store
    .listIssues({ state: "all" })
    .some((i) => i.comments.some((c) => c.body.includes("A person stopped the pipeline")));

/** One start, nothing merged, and the issue is neither queued nor called a failure. */
export function stoppedForGood(e: Evidence): readonly string[] {
  const [issue] = e.issues;
  const wrong = ["shipwright", "in-progress", "pipeline/failed", "pipeline/complete"];
  const left = issue?.labels.filter((l) => wrong.includes(l)) ?? [];
  return [
    ...(left.length > 0 ? [`the stopped issue still has ${left.join(", ")}`] : []),
    ...(e.pulls.some((p) => p.state === "merged") ? ["a rejected change was merged"] : []),
  ];
}
