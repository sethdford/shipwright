import type { LoopGitPort, LoopPorts, TextArtifactStore } from "../contexts/delivery";
import type { Durability } from "../shared/kernel/durability";
import type { AgentRunner } from "../shared/kernel/ports";
import { err, ok } from "../shared/kernel/result";
import { createInMemoryDurability } from "./in-memory-durability";

function makeStore(initial: Record<string, string> = {}): {
  store: TextArtifactStore;
  files: Map<string, string>;
} {
  const files = new Map<string, string>(Object.entries(initial));
  return {
    files,
    store: {
      read: async (p) =>
        files.has(p) ? ok(files.get(p) ?? "") : err({ kind: "not_found", message: p }),
      write: async (p, text) => {
        files.set(p, text);
        return ok(undefined);
      },
      exists: async (p) => files.has(p),
      remove: async (p) => {
        files.delete(p);
        return ok(undefined);
      },
      list: async () => ok([...files.keys()]),
    },
  };
}

export interface FakeLoopOptions {
  readonly responses: readonly string[];
  readonly testResults?: readonly boolean[];
  readonly insertions?: number;
  /** Every iteration leaves the same diff: the agent changes nothing after its first edit. */
  readonly sameDiff?: boolean;
  readonly diffText?: string | ((agentCalls: number) => string);
  readonly budgetExhausted?: boolean;
  readonly initialArtifacts?: Record<string, string>;
  readonly durability?: Durability;
  readonly fileContents?: Record<string, string>;
  readonly git?: Partial<LoopGitPort>;
}

/** What the fakes saw. */
interface Seen {
  agentCalls: number;
  testCalls: number;
  readonly commits: number[];
  readonly diffBases: (string | undefined)[];
}

const fakeAgent = (opts: FakeLoopOptions, seen: Seen): AgentRunner => ({
  decide: async () =>
    err({
      kind: "execution",
      message: "unused",
      usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
    }),
  runTask: async () => {
    const call = Math.min(seen.agentCalls++, opts.responses.length - 1);
    return ok({
      summary: opts.responses[call] ?? "",
      usage: { costUsd: 0.05, inputTokens: 200, outputTokens: 80, durationMs: 10 },
      turns: 1,
      sessionId: "sess-1",
    });
  },
});

const fakeGit = (opts: FakeLoopOptions, seen: Seen): LoopGitPort => ({
  isGitRepo: async () => true,
  repoRoot: async () => ok("/repo"),
  headSha: async () => ok("deadbeef00000000000000000000000000000000"),
  diffStatInsertions: async (_cwd, base) => {
    seen.diffBases.push(base);
    return opts.insertions ?? 10;
  },
  diffText: async (_cwd, base) => {
    seen.diffBases.push(base);
    const d = opts.diffText;
    return typeof d === "function" ? d(seen.agentCalls) : (d ?? "+ export const ok = true;\n");
  },
  diffHash: async (_cwd, base) => {
    seen.diffBases.push(base);
    return opts.sameDiff ? "hash-same" : `hash-${seen.agentCalls}`;
  },
  statusShort: async () => "M src/a.ts",
  recentLog: async () => "deadbee init",
  commitCount: async () => seen.commits.length,
  autoCommit: async () => {
    seen.commits.push(seen.agentCalls);
    return ok(true);
  },
  ...opts.git,
});

const fakeInputs = (
  opts: FakeLoopOptions,
  seen: Seen,
): Pick<LoopPorts, "commands" | "files" | "costs" | "budget"> => ({
  commands: {
    run: async () => {
      const results = opts.testResults ?? [];
      const passed = results[Math.min(seen.testCalls++, results.length - 1)] ?? true;
      return ok({ passed, timedOut: false, tail: passed ? "all passed" : "FAIL: expected 1" });
    },
  },
  files: {
    readText: async (path) => {
      const text = opts.fileContents?.[path];
      return text === undefined ? err({ kind: "not_found", message: path }) : ok(text);
    },
  },
  costs: { record: async () => {} },
  budget: {
    checkDailyBudget: async () => {
      const exhausted = opts.budgetExhausted ?? false;
      return ok({ exhausted, spentUsd: exhausted ? 10 : 1, limitUsd: 10 });
    },
  },
});

/** A loop's ports with a scripted agent, tests that answer as told, and no file or process touched. */
export function fakeLoopPorts(opts: FakeLoopOptions) {
  let clock = 1_700_000_000_000;
  const durability = opts.durability ?? createInMemoryDurability(() => clock);
  const { store, files } = makeStore(opts.initialArtifacts);
  const seen: Seen = { agentCalls: 0, testCalls: 0, commits: [], diffBases: [] };
  const ports: LoopPorts = {
    durability,
    agent: fakeAgent(opts, seen),
    git: fakeGit(opts, seen),
    artifacts: store,
    ...fakeInputs(opts, seen),
    now: () => (clock += 1000),
    sleep: async () => {},
    cwd: () => "/repo",
    checkClaudeAvailable: async () => true,
  };
  const { commits, diffBases } = seen;
  return { ports, durability, artifacts: files, commits, diffBases };
}
