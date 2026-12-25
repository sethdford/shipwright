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

/** A loop's ports with a scripted agent, tests that answer as told, and no file or process touched. */
export function fakeLoopPorts(opts: {
  responses: readonly string[];
  testResults?: readonly boolean[];
  insertions?: number;
  /** Every iteration leaves the same diff: the agent changes nothing after its first edit. */
  sameDiff?: boolean;
  diffText?: string | ((agentCalls: number) => string);
  budgetExhausted?: boolean;
  initialArtifacts?: Record<string, string>;
  durability?: Durability;
  fileContents?: Record<string, string>;
  git?: Partial<LoopGitPort>;
}): {
  ports: LoopPorts;
  durability: Durability;
  artifacts: Map<string, string>;
  commits: number[];
  diffBases: (string | undefined)[];
} {
  let clock = 1_700_000_000_000;
  const durability = opts.durability ?? createInMemoryDurability(() => clock);
  const { store, files } = makeStore(opts.initialArtifacts);
  const commits: number[] = [];
  const diffBases: (string | undefined)[] = [];
  let agentCall = 0;
  let testCall = 0;

  const agent: AgentRunner = {
    decide: async () =>
      err({
        kind: "execution",
        message: "unused",
        usage: { costUsd: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
      }),
    runTask: async () => {
      const text = opts.responses[Math.min(agentCall++, opts.responses.length - 1)] ?? "";
      return ok({
        summary: text,
        usage: { costUsd: 0.05, inputTokens: 200, outputTokens: 80, durationMs: 10 },
        turns: 1,
        sessionId: "sess-1",
      });
    },
  };

  const git: LoopGitPort = {
    isGitRepo: async () => true,
    repoRoot: async () => ok("/repo"),
    headSha: async () => ok("deadbeef00000000000000000000000000000000"),
    diffStatInsertions: async (_cwd, base) => {
      diffBases.push(base);
      return opts.insertions ?? 10;
    },
    diffText: async (_cwd, base) => {
      diffBases.push(base);
      const d = opts.diffText;
      return typeof d === "function" ? d(agentCall) : (d ?? "+ export const ok = true;\n");
    },
    diffHash: async (_cwd, base) => {
      diffBases.push(base);
      return opts.sameDiff ? "hash-same" : `hash-${agentCall}`;
    },
    statusShort: async () => "M src/a.ts",
    recentLog: async () => "deadbee init",
    commitCount: async () => commits.length,
    autoCommit: async () => {
      commits.push(agentCall);
      return ok(true);
    },
    ...opts.git,
  };

  const ports: LoopPorts = {
    durability,
    agent,
    commands: {
      run: async () => {
        const passed = opts.testResults
          ? (opts.testResults[Math.min(testCall++, opts.testResults.length - 1)] ?? true)
          : true;
        return ok({ passed, timedOut: false, tail: passed ? "all passed" : "FAIL: expected 1" });
      },
    },
    git,
    artifacts: store,
    files: {
      readText: async (p) =>
        opts.fileContents?.[p] !== undefined
          ? ok(opts.fileContents[p] ?? "")
          : err({ kind: "not_found", message: p }),
    },
    costs: { record: async () => {} },
    budget: {
      checkDailyBudget: async () =>
        ok({
          exhausted: opts.budgetExhausted ?? false,
          spentUsd: opts.budgetExhausted ? 10 : 1,
          limitUsd: 10,
        }),
    },
    now: () => (clock += 1000),
    sleep: async () => {},
    cwd: () => "/repo",
    checkClaudeAvailable: async () => true,
  };
  return { ports, durability, artifacts: files, commits, diffBases };
}
