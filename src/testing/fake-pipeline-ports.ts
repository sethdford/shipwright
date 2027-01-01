/** In-memory `PipelinePorts` for driving whole pipeline runs in tests. */
import type { AgentCost, PipelinePorts, PipelineTemplate } from "../contexts/delivery";
import type { Durability } from "../shared/kernel/durability";
import type { AgentRunner } from "../shared/kernel/ports";
import { err, ok } from "../shared/kernel/result";
import { fakeAcceptance } from "./fake-acceptance";
import { createInMemoryDurability } from "./in-memory-durability";

export const TEMPLATE: PipelineTemplate = {
  name: "standard",
  description: "Standard pipeline",
  defaults: { model: "opus", agents: 1 },
  stages: [
    { id: "intake", enabled: true, gate: "auto", config: {} },
    { id: "plan", enabled: true, gate: "approve", config: {} },
    { id: "build", enabled: true, gate: "auto", config: {} },
    { id: "test", enabled: true, gate: "auto", config: {} },
    { id: "review", enabled: true, gate: "auto", config: {} },
    { id: "pr", enabled: true, gate: "auto", config: {} },
  ],
};

export interface FakePipelineOptions {
  durability?: Durability;
  testResults?: readonly boolean[];
  template?: PipelineTemplate;
  issueLabels?: readonly string[];
  reviewSummary?: string;
  budgetExhausted?: boolean;
  issueState?: "open" | "closed";
  /** What each build's patch did; the last value repeats. */
  patches?: readonly boolean[];
  diffStat?: string;
  crashInBuild?: { armed: boolean };
}

/** What the fakes saw. */
class Seen {
  readonly artifacts = new Map<string, string>();
  readonly recordedCosts: AgentCost[] = [];
  readonly prCreated: string[] = [];
  readonly pushKeys: string[] = [];
  testCalls = 0;
  agentCalls = 0;
  handoffs = 0;
}

/** The value for call number `call`; the last one repeats, and none at all means true. */
const nth = (values: readonly boolean[] | undefined, call: number): boolean =>
  values?.[Math.min(call, values.length - 1)] ?? true;

const fakeAgent = (opts: FakePipelineOptions, seen: Seen): AgentRunner => ({
  decide: async () =>
    err({
      kind: "execution",
      message: "unused",
      usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
    }),
  runTask: async ({ prompt }) => {
    seen.agentCalls += 1;
    const summary =
      !prompt.includes("VERDICT: APPROVE") && prompt.includes("plan")
        ? "# Plan\n### Task Checklist\n- [ ] Build\n### Definition of Done\n- [ ] Tests pass\n"
        : (opts.reviewSummary ?? "# Review\nLooks good.\nVERDICT: APPROVE");
    return ok({
      summary,
      usage: { costUsd: 0.1, inputTokens: 500, outputTokens: 150, durationMs: 10 },
      turns: 1,
      sessionId: "p-1",
    });
  },
});

function fakeCheckout(
  opts: FakePipelineOptions,
  seen: Seen,
): Pick<PipelinePorts, "git" | "handoff" | "commands"> {
  return {
    commands: {
      run: async () => {
        const passed = nth(opts.testResults, seen.testCalls++);
        return ok({ passed, timedOut: false, tail: passed ? "ok" : "FAIL" });
      },
    },
    git: {
      isGitRepo: async () => true,
      repoRoot: async () => ok("/repo"),
      currentBranch: async () => ok("main"),
      headSha: async () => ok("1111111111111111111111111111111111111111"),
      checkoutNewBranch: async () => ok(undefined),
      checkoutBranch: async () => ok(undefined),
      detectTestCmd: async () => "bun test",
      diffStat: async () => opts.diffStat ?? "src/feature.ts | 10 +++",
    },
    handoff: {
      prepare: async () => ok("/tmp/scratch"),
      exportAndApply: async () =>
        nth(opts.patches, seen.handoffs++)
          ? ok({ applied: true, sha: "2222222222222222222222222222222222222222" })
          : ok({ applied: false }),
      carryOver: async () => ok("/tmp/carried"),
      cleanup: async () => {},
    },
  };
}

function fakeGithub(
  opts: FakePipelineOptions,
  seen: Seen,
): Pick<PipelinePorts, "githubReader" | "githubWriter"> {
  return {
    githubReader: {
      isAvailable: async () => true,
      getIssue: async (n) =>
        ok({
          number: n,
          title: "JWT Auth",
          body: "Add JWT",
          labels: opts.issueLabels ?? ["feature"],
          ...(opts.issueState ? { state: opts.issueState } : {}),
        }),
    },
    githubWriter: {
      createPullRequest: async (_f, _k, req) => {
        const url = `https://github.com/org/repo/pull/${seen.prCreated.length + 1}`;
        seen.prCreated.push(`${req.title}:${url}`);
        return ok({ url, action: "done" });
      },
      commentOnIssue: async () => ok("done"),
      editIssueLabels: async () => ok("done"),
      pushBranch: async (_fence, key) => {
        seen.pushKeys.push(key);
        return ok("done");
      },
    },
  };
}

function fakeStores(
  opts: FakePipelineOptions,
  { artifacts, recordedCosts }: Seen,
): Pick<PipelinePorts, "artifacts" | "templates" | "costs" | "budget"> {
  const tpl = opts.template ?? TEMPLATE;
  return {
    artifacts: {
      read: async (p) =>
        artifacts.has(p) ? ok(artifacts.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p, t) => {
        artifacts.set(p, t);
        return ok(undefined);
      },
      exists: async (p) => artifacts.has(p),
      remove: async (p) => {
        artifacts.delete(p);
        return ok(undefined);
      },
      list: async () => ok([...artifacts.keys()]),
    },
    templates: {
      find: async () => ok({ path: `/templates/${tpl.name}.json`, template: tpl }),
      list: async () => ok([tpl]),
    },
    costs: {
      record: async (entry) => {
        recordedCosts.push(entry);
      },
    },
    budget: {
      checkDailyBudget: async () =>
        ok({ exhausted: opts.budgetExhausted === true, spentUsd: 2.14, limitUsd: 1 }),
    },
  };
}

export function makePipelinePorts(opts: FakePipelineOptions = {}) {
  let clock = 1_700_000_000_000;
  const durability = opts.durability ?? createInMemoryDurability(() => clock);
  const seen = new Seen();
  const ports: PipelinePorts = {
    durability,
    agent: fakeAgent(opts, seen),
    ...fakeCheckout(opts, seen),
    ...fakeGithub(opts, seen),
    ...fakeStores(opts, seen),
    acceptance: fakeAcceptance(),
    loopRunner: {
      runBuildLoop: async () => {
        if (opts.crashInBuild?.armed) throw new Error("machine lost");
        return ok({ output: "LOOP_COMPLETE" });
      },
    },
    preflight: { check: async () => ok(undefined) },
    now: () => (clock += 1000),
    cwd: () => "/repo",
  };
  const { artifacts, recordedCosts, prCreated, pushKeys } = seen;
  return {
    ports,
    durability,
    artifacts,
    recordedCosts,
    prCreated,
    pushKeys,
    getHandoffApplied: () => seen.handoffs,
    getAgentCalls: () => seen.agentCalls,
  };
}
