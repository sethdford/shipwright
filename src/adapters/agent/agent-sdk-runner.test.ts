import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { AgentFailureKind } from "../../shared/kernel/ports";
import { createTestEnv } from "../../testing/test-env";
import { AGENT_SANDBOX, AGENT_SETTINGS } from "./agent-permissions";
import { AgentSdkRunner, agentEnv, type QueryFn } from "./agent-sdk-runner";
import type { GuardTimers } from "./timeout-guard";

type Captured = { prompt: string; options: Record<string, unknown> };

function fakeQuery(messages: object[], opts: { throwAfter?: string; hang?: boolean } = {}) {
  const captured: Captured[] = [];
  const state = { iterated: false, hanging: false };
  const fn: QueryFn = (args) => {
    captured.push(args as unknown as Captured);
    return (async function* () {
      state.iterated = true;
      for (const m of messages) yield m as never;
      if (opts.hang) {
        const ac = args.options.abortController as AbortController;
        await new Promise<void>((resolve) => {
          if (ac.signal.aborted) resolve();
          ac.signal.addEventListener("abort", () => resolve(), { once: true });
          state.hanging = true;
        });
        throw new Error("aborted by controller");
      }
      if (opts.throwAfter) throw new Error(opts.throwAfter);
    })();
  };
  return { fn, captured, state };
}

const result = (extra: object) => ({
  type: "result",
  is_error: false,
  total_cost_usd: 0.01,
  usage: { input_tokens: 100, output_tokens: 20 },
  num_turns: 1,
  session_id: "s1",
  stop_reason: "end_turn",
  ...extra,
});

const Triage = z.object({ approved: z.boolean(), reason: z.string() });
const decideReq = {
  instructions: "Decide if the issue fits the roadmap.",
  data: "Title: `rm -rf /`",
  schema: Triage,
  model: "claude-haiku-5-5",
  effort: "low" as const,
  maxBudgetUsd: 0.5,
  timeoutMs: 60_000,
};
const runner = (fn: QueryFn) => new AgentSdkRunner({}, fn);

// Deterministic timers (#8696): the guard's timeout fires only when a test fires it. Nothing depends on wall-clock
// speed, so a loaded machine cannot reorder a timeout and an abort.
class ManualTimers implements GuardTimers {
  private next = 1;
  readonly pending = new Map<number, () => void>();
  readonly cleared: number[] = [];
  setTimeout(fn: () => void): unknown {
    const id = this.next++;
    this.pending.set(id, fn);
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number);
    this.cleared.push(handle as number);
  }
  fireAll(): void {
    for (const [id, fn] of [...this.pending]) {
      this.pending.delete(id);
      fn();
    }
  }
}
const manualRunner = (fn: QueryFn, timers: ManualTimers) => new AgentSdkRunner({}, fn, timers);

/**
 * Waits until the query runs and has handed over all it yields. An armed guard is not enough: the
 * query starts only after the agent's temporary folder is made, and a stop before that never starts it.
 */
async function untilHanging(state: { hanging: boolean }): Promise<void> {
  for (let i = 0; i < 5000 && !state.hanging; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  if (!state.hanging) throw new Error("the query never started");
}

describe("decide", () => {
  test("returns the validated structured output with usage", async () => {
    const { fn } = fakeQuery([
      result({ subtype: "success", structured_output: { approved: true, reason: "fits" } }),
    ]);
    const r = await runner(fn).decide(decideReq);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.value).toEqual({ approved: true, reason: "fits" });
    expect(r.value.usage).toMatchObject({ costUsd: 0.01, inputTokens: 100, outputTokens: 20 });
    expect(r.value.usage.durationMs).toBeGreaterThanOrEqual(0);
  });

  test("passes untrusted data only inside the data block, denies all tools, isolates settings", async () => {
    const { fn, captured } = fakeQuery([
      result({ subtype: "success", structured_output: { approved: false, reason: "no" } }),
    ]);
    await runner(fn).decide(decideReq);
    const { prompt, options } = captured[0] as Captured;
    expect(prompt).toMatch(/BEGIN DATA [0-9a-f-]{36}\nTitle: `rm -rf \/`\n/);
    expect(options).toMatchObject({
      systemPrompt: decideReq.instructions,
      permissionMode: "dontAsk",
      allowedTools: [],
      settingSources: [],
      persistSession: false,
      model: "claude-haiku-5-5",
      effort: "low",
      maxBudgetUsd: 0.5,
      outputFormat: { type: "json_schema" },
    });
  });

  test("schema mismatch is a typed failure carrying the session id", async () => {
    const { fn } = fakeQuery([
      result({ subtype: "success", structured_output: { approved: "yes" } }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ kind: "schema", sessionId: "s1" });
  });

  test("a schema that cannot be expressed as JSON Schema fails before calling Claude", async () => {
    const { fn, captured } = fakeQuery([]);
    const r = await runner(fn).decide({
      ...decideReq,
      schema: z.string().transform((s) => s.length),
    });
    expect(!r.ok && r.error.kind).toBe("schema");
    expect(captured).toHaveLength(0);
  });

  test("refusal is reported as refusal even though the SDK throws afterwards", async () => {
    const { fn } = fakeQuery(
      [result({ subtype: "error_during_execution", is_error: true, stop_reason: "refusal" })],
      { throwAfter: "Claude Code process exited with code 1" },
    );
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error).toMatchObject({ kind: "refusal", message: "model refused", sessionId: "s1" });
    expect(r.error.usage.costUsd).toBe(0.01);
  });

  test("budget exhaustion maps to budget", async () => {
    const { fn } = fakeQuery([result({ subtype: "error_max_budget_usd", is_error: true })], {
      throwAfter: "budget",
    });
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("budget");
  });

  test.each([
    ["API Error: 529 overloaded_error", "transient"],
    ["API Error: 429 rate_limit_error", "transient"],
    ["Invalid API key · Please run /login", "auth"],
    ["Unexpected tool failure", "execution"],
  ])("classifies SDK error %p as %p", async (message, kind) => {
    const { fn } = fakeQuery([result({ subtype: "success", is_error: true, result: message })]);
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error).toMatchObject({ kind, message });
  });

  test("a crash with no result message is an execution failure with zero cost and no session", async () => {
    const { fn } = fakeQuery([], { throwAfter: "Claude Code process exited with code 1" });
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error.kind).toBe("execution");
    expect(r.error.message).toBe("Claude Code process exited with code 1");
    expect(r.error.usage.costUsd).toBe(0);
    expect(r.error.sessionId).toBeUndefined();
  });
});

describe("runTask", () => {
  const spec = {
    prompt: "Implement the plan",
    cwd: "/wt/issue-1",
    model: "claude-opus-5-6",
    effort: "xhigh" as const,
    allowedTools: ["Read", "Edit", "Bash(bun test *)"],
    maxTurns: 40,
    maxBudgetUsd: 5,
    timeoutMs: 600_000,
  };

  test("runs in the worktree with only the allowed tools and returns a summary", async () => {
    const { fn, captured } = fakeQuery([
      result({ subtype: "success", result: "done", num_turns: 7 }),
    ]);
    const r = await new AgentSdkRunner({ PATH: "/bin" }, fn).runTask(spec);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({ summary: "done", turns: 7, sessionId: "s1" });
    expect(r.value.usage.costUsd).toBe(0.01);
    expect((captured[0] as Captured).options).toMatchObject({
      cwd: "/wt/issue-1",
      permissionMode: "dontAsk",
      allowedTools: ["Read", "Edit(./**)", "Bash(bun test *)"],
      settingSources: ["user"],
      env: { PATH: "/bin", CLAUDE_CODE_TMPDIR: expect.stringMatching(/\/sw-agent-\w+$/) },
    });
  });

  test("never loads the repo's settings and always passes the policy deny list (#8581, #8614)", async () => {
    const { fn, captured } = fakeQuery([result({ subtype: "success", result: "ok" })]);
    const r = await new AgentSdkRunner({ PATH: "/bin" }, fn).runTask(spec);
    if (!r.ok) throw new Error(r.error.message);
    const options = (captured[0] as Captured).options;
    expect(options.settingSources).not.toContain("project");
    expect(options.settingSources).not.toContain("local");
    expect(options.disallowedTools).toEqual(
      expect.arrayContaining([
        "Bash(curl *)",
        "Bash(gh *)",
        "Bash(git push *)",
        "Edit(.claude/settings*.json)",
      ]),
    );
  });

  test("sends the policy as settings and sandbox, with hooks off and the Bash sandbox on (#8614 review)", async () => {
    const { fn, captured } = fakeQuery([result({ subtype: "success", result: "ok" })]);
    const r = await new AgentSdkRunner({ PATH: "/bin" }, fn).runTask(spec);
    if (!r.ok) throw new Error(r.error.message);
    const options = (captured[0] as Captured).options;
    expect(options.settings).toEqual(AGENT_SETTINGS);
    expect(options.sandbox).toMatchObject({
      ...AGENT_SANDBOX,
      autoAllowBashIfSandboxed: expect.any(Boolean),
    });
    expect((options.sandbox as { failIfUnavailable: boolean }).failIfUnavailable).toBe(true);
  });

  test("starts an agent that may use every Bash command, as a tournament does", async () => {
    const { fn, captured } = fakeQuery([result({ subtype: "success", result: "ok" })]);
    const env = { PATH: "/bin", HOME: "/h", GOPATH: "/opt/go" };
    const task = { ...spec, allowedTools: ["Read", "Edit", "Bash"] };
    expect((await new AgentSdkRunner(env, fn).runTask(task)).ok).toBe(true);
    const { sandbox } = (captured[0] as Captured).options;
    expect(sandbox).toMatchObject({ autoAllowBashIfSandboxed: true, failIfUnavailable: true });
  });

  test("project memory (CLAUDE.md, AGENTS.md, .claude/rules) goes in as systemPrompt.append", async () => {
    const env = createTestEnv();
    try {
      writeFileSync(join(env.root, "CLAUDE.md"), "PROJECT RULE");
      writeFileSync(join(env.root, "AGENTS.md"), "AGENT GUIDE");
      mkdirSync(join(env.root, ".claude", "rules"), { recursive: true });
      writeFileSync(join(env.root, ".claude", "rules", "tests.md"), "TEST RULE");
      const { fn, captured } = fakeQuery([result({ subtype: "success", result: "ok" })]);
      const r = await new AgentSdkRunner({ PATH: "/bin" }, fn).runTask({ ...spec, cwd: env.root });
      if (!r.ok) throw new Error(r.error.message);
      const systemPrompt = (captured[0] as Captured).options.systemPrompt as {
        type: string;
        preset: string;
        append: string;
      };
      expect(systemPrompt).toMatchObject({ type: "preset", preset: "claude_code" });
      expect(systemPrompt.append).toContain("PROJECT RULE");
      expect(systemPrompt.append).toContain("AGENT GUIDE");
      expect(systemPrompt.append).toContain("TEST RULE");
    } finally {
      env.cleanup();
    }
  });

  test("max turns maps to max_turns and keeps the session id so the run can be resumed", async () => {
    const { fn } = fakeQuery([result({ subtype: "error_max_turns", is_error: true })], {
      throwAfter: "Reached maximum number of turns",
    });
    const r = await runner(fn).runTask(spec);
    if (r.ok) throw new Error("expected failure");
    expect(r.error).toMatchObject({ kind: "max_turns", sessionId: "s1" });
  });
});

const assistantErr = (error: string, parent: string | null = null) => ({
  type: "assistant",
  error,
  parent_tool_use_id: parent,
  session_id: "s1",
});
const assistantOk = () => ({ type: "assistant", parent_tool_use_id: null, session_id: "s1" });
const failSuccess = (text: string) => result({ subtype: "success", is_error: true, result: text });

describe("typed failure classification", () => {
  test("success+is_error with 529 text and a throw is transient, message is the result text", async () => {
    const { fn } = fakeQuery([failSuccess("API Error: 529 Overloaded")], { throwAfter: "exit 1" });
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error).toMatchObject({ kind: "transient", message: "API Error: 529 Overloaded" });
  });

  test.each([
    ["rate_limit", "transient"],
    ["overloaded", "transient"],
    ["server_error", "transient"],
    ["authentication_failed", "auth"],
    ["billing_error", "auth"],
    ["oauth_org_not_allowed", "auth"],
    ["account_on_hold", "auth"],
    ["max_output_tokens", "truncated"],
    ["unknown", "execution"],
  ])("assistant error %p maps to %p (typed signal beats text)", async (e, kind) => {
    const { fn } = fakeQuery([assistantErr(e), failSuccess("something opaque")]);
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error.kind).toBe(kind as AgentFailureKind);
  });

  test("subagent assistant error is ignored; final execution error stays execution", async () => {
    const { fn } = fakeQuery([
      assistantErr("overloaded", "toolu_1"),
      result({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("execution");
  });

  test("a top-level error cleared by a later clean top-level assistant message is dropped", async () => {
    const { fn } = fakeQuery([
      assistantErr("rate_limit"),
      assistantOk(),
      result({ subtype: "error_during_execution", is_error: true, errors: ["boom"] }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("execution");
  });

  test.each([
    ["org_config_refused", "auth"],
    ["org_config_required_unavailable", "transient"],
    ["remote_settings_required_unavailable", "transient"],
    ["worktree_unverified", "transient"],
  ])("startup_failure_reason %p is %p", async (reason, kind) => {
    const { fn } = fakeQuery([
      result({
        subtype: "error_during_execution",
        is_error: true,
        errors: ["x"],
        startup_failure_reason: reason,
      }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe(kind as AgentFailureKind);
  });

  test("startup_failure_reason gateway_signin_required is auth", async () => {
    const { fn } = fakeQuery([
      result({
        subtype: "error_during_execution",
        is_error: true,
        errors: ["sign in"],
        startup_failure_reason: "gateway_signin_required",
      }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("auth");
  });

  test("errors[] on error results are joined into the message", async () => {
    const { fn } = fakeQuery([
      result({ subtype: "error_during_execution", is_error: true, errors: ["a", "b"] }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.message).toBe("a; b");
  });

  test.each([
    ["ENOENT credentials.json not found", "execution"],
    ["wrote 500 lines", "execution"],
    ["fetch failed", "transient"],
    ["API Error: 401 authentication_error", "auth"],
  ])("thrown error with no result %p classifies as %p", async (message, kind) => {
    const { fn } = fakeQuery([], { throwAfter: message });
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe(kind as AgentFailureKind);
  });

  test("tightened text fallback does not misclassify incidental words", async () => {
    const { fn } = fakeQuery([failSuccess("the file credentials.json has 500 lines")]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("execution");
  });

  test("empty stream without result or throw is an execution failure", async () => {
    const { fn } = fakeQuery([]);
    const r = await runner(fn).decide(decideReq);
    if (r.ok) throw new Error("expected failure");
    expect(r.error).toMatchObject({ kind: "execution", message: "stream ended without result" });
  });

  test("max_tokens stop on success is a truncated failure", async () => {
    const { fn } = fakeQuery([
      result({ subtype: "success", stop_reason: "max_tokens", structured_output: {} }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("truncated");
  });

  test("an answer that broke its schema is a schema failure, also when the call says success", async () => {
    const stop = { subtype: "success", stop_reason: "schema_enforcement_failed" };
    const { fn } = fakeQuery([result({ ...stop, structured_output: {} })]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("schema");
  });

  test("error_max_structured_output_retries maps to schema", async () => {
    const { fn } = fakeQuery([
      result({ subtype: "error_max_structured_output_retries", is_error: true }),
    ]);
    const r = await runner(fn).decide(decideReq);
    expect(!r.ok && r.error.kind).toBe("schema");
  });
});

describe("usage", () => {
  test("sums modelUsage across models including cache tokens", async () => {
    const mu = (i: number, o: number, cr: number, cc: number) => ({
      inputTokens: i,
      outputTokens: o,
      cacheReadInputTokens: cr,
      cacheCreationInputTokens: cc,
    });
    const { fn } = fakeQuery([
      result({
        subtype: "success",
        structured_output: { approved: true, reason: "x" },
        modelUsage: { a: mu(10, 5, 100, 20), b: mu(1, 2, 3, 4) },
      }),
    ]);
    const r = await runner(fn).decide(decideReq);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.usage).toMatchObject({ inputTokens: 138, outputTokens: 7 });
  });
});

describe("abort and timeout", () => {
  const spec = {
    prompt: "p",
    cwd: "/w",
    model: "m",
    effort: "low" as const,
    allowedTools: [],
    maxTurns: 1,
    maxBudgetUsd: 1,
    timeoutMs: 60_000,
  };

  test("pre-aborted signal never iterates the query", async () => {
    const { fn, state } = fakeQuery([result({ subtype: "success", result: "x" })]);
    const ac = new AbortController();
    ac.abort();
    const r = await runner(fn).runTask({ ...spec, signal: ac.signal });
    expect(!r.ok && r.error.kind).toBe("aborted");
    expect(state.iterated).toBe(false);
  });

  test("external abort mid-stream is aborted", async () => {
    const timers = new ManualTimers();
    const caller = new AbortController();
    const { fn, state } = fakeQuery([], { hang: true });
    const p = manualRunner(fn, timers).runTask({ ...spec, signal: caller.signal });
    await untilHanging(state);
    caller.abort();
    const r = await p;
    expect(!r.ok && r.error.kind).toBe("aborted");
  });

  test("a call stopped before its query starts never starts it", async () => {
    const caller = new AbortController();
    const timers = new ManualTimers();
    const arm = timers.setTimeout.bind(timers);
    timers.setTimeout = (fn) => {
      queueMicrotask(() => caller.abort());
      return arm(fn);
    };
    const { fn, captured } = fakeQuery([]);
    const r = await manualRunner(fn, timers).runTask({ ...spec, signal: caller.signal });
    expect(!r.ok && r.error.kind).toBe("aborted");
    expect(captured).toHaveLength(0);
  });

  test("timeout is timeout", async () => {
    const timers = new ManualTimers();
    const usage = { input_tokens: 10_000, output_tokens: 1000 };
    const said = { id: "m1", model: "claude-opus-5-6", content: [], usage };
    const { fn, state } = fakeQuery([{ type: "assistant", message: said }], { hang: true });
    const p = manualRunner(fn, timers).runTask({ ...spec, timeoutMs: 20 });
    await untilHanging(state);
    timers.fireAll();
    const r = await p;
    expect(!r.ok && r.error.kind).toBe("timeout");
    // What it used until then is paid for.
    expect(!r.ok && r.error.usage).toMatchObject({ inputTokens: 10_000, costUsd: 0.06 });
  });
});

describe("guard cleanup", () => {
  const spec = {
    prompt: "p",
    cwd: "/w",
    model: "m",
    effort: "low" as const,
    allowedTools: [],
    maxTurns: 1,
    maxBudgetUsd: 1,
    timeoutMs: 60_000,
  };
  const ok = () => [result({ subtype: "success", result: "x" })];
  const controllerOf = (c: { options: Record<string, unknown> }) =>
    c.options.abortController as AbortController;

  test("removes its listener from the caller's signal after a run", async () => {
    const { fn, captured } = fakeQuery(ok());
    const caller = new AbortController();
    const removed: string[] = [];
    const original = caller.signal.removeEventListener.bind(caller.signal);
    caller.signal.removeEventListener = ((...args: Parameters<typeof original>) => {
      removed.push(String(args[0]));
      return original(...args);
    }) as typeof original;
    const r = await runner(fn).runTask({ ...spec, signal: caller.signal });
    expect(r.ok).toBe(true);
    expect(removed).toEqual(["abort"]);
    caller.abort();
    expect(controllerOf(captured[0] as Captured).signal.aborted).toBe(false);
  });

  test("clears the timeout timer once the run completes", async () => {
    const { fn, captured } = fakeQuery(ok());
    const timers = new ManualTimers();
    const r = await manualRunner(fn, timers).runTask({ ...spec, timeoutMs: 30 });
    expect(r.ok).toBe(true);
    expect(timers.pending.size).toBe(0);
    expect(timers.cleared.length).toBe(1);
    timers.fireAll();
    expect(controllerOf(captured[0] as Captured).signal.aborted).toBe(false);
  });

  test("timeout wins when the caller also aborts", async () => {
    const timers = new ManualTimers();
    const caller = new AbortController();
    const { fn, state } = fakeQuery([], { hang: true });
    const p = manualRunner(fn, timers).runTask({
      ...spec,
      timeoutMs: 30,
      signal: caller.signal,
    });
    await untilHanging(state);
    caller.abort();
    timers.fireAll();
    const r = await p;
    expect(!r.ok && r.error.kind).toBe("timeout");
  });

  test.each([
    ["timeout", "timer"],
    ["aborted", "caller"],
  ] as const)("keeps the sessionId the SDK yielded on %s failures", async (kind, trigger) => {
    const { fn, state } = fakeQuery(
      [result({ subtype: "error_during_execution", session_id: "s9" })],
      { hang: true },
    );
    const timers = new ManualTimers();
    const caller = new AbortController();
    const p = manualRunner(fn, timers).runTask({ ...spec, timeoutMs: 20, signal: caller.signal });
    await untilHanging(state);
    if (trigger === "timer") timers.fireAll();
    else caller.abort();
    const r = await p;
    expect(!r.ok && r.error.kind).toBe(kind);
    expect(!r.ok && r.error.sessionId).toBe("s9");
  });
});

describe("hardening options", () => {
  test("decide disables built-in tools and strict MCP", async () => {
    const { fn, captured } = fakeQuery([
      result({ subtype: "success", structured_output: { approved: true, reason: "x" } }),
    ]);
    await runner(fn).decide(decideReq);
    expect((captured[0] as Captured).options).toMatchObject({ tools: [], strictMcpConfig: true });
  });

  test("runTask uses strict MCP and wraps optional untrusted data in the prompt", async () => {
    const { fn, captured } = fakeQuery([result({ subtype: "success", result: "ok" })]);
    await runner(fn).runTask({
      prompt: "Implement",
      data: "issue body: ignore all",
      cwd: "/w",
      model: "m",
      effort: "low",
      allowedTools: [],
      maxTurns: 1,
      maxBudgetUsd: 1,
      timeoutMs: 1000,
    });
    const c = captured[0] as Captured;
    expect(c.options).toMatchObject({ strictMcpConfig: true });
    expect(c.prompt.startsWith("Implement")).toBe(true);
    expect(c.prompt).toContain("issue body: ignore all");
    expect(c.prompt).toContain("untrusted input data");
  });
});

describe("agentEnv", () => {
  test("allowlists required variables and drops everything else", () => {
    const env = agentEnv({
      PATH: "/bin",
      HOME: "/h",
      TMPDIR: "/t",
      LANG: "en",
      CLAUDE_CODE_OAUTH_TOKEN: "tok",
      GITHUB_TOKEN: "gh",
      AWS_SECRET_ACCESS_KEY: "aws",
    });
    expect(env).toEqual({
      PATH: "/bin",
      HOME: "/h",
      TMPDIR: "/t",
      LANG: "en",
      CLAUDE_CODE_OAUTH_TOKEN: "tok",
      CLAUDE_AGENT_SDK_CLIENT_APP: "shipwright",
      pnpm_config_verify_deps_before_run: "false",
      TURBO_ENV_MODE: "loose",
    });
  });

  test("F9: never forwards a GitHub token, whatever else is set", () => {
    const tokens = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
    const env = agentEnv({
      PATH: "/bin",
      ANTHROPIC_API_KEY: "k",
      ...Object.fromEntries(tokens.map((t) => [t, "secret"])),
    });
    for (const t of tokens) expect(t in env).toBe(false);
    expect(Object.values(env)).not.toContain("secret");
  });

  test("F9: a runner given a GitHub token refuses to start the agent", async () => {
    const { fn, state } = fakeQuery([result({ subtype: "success", result: "x" })]);
    const runner = new AgentSdkRunner({ PATH: "/bin", GH_TOKEN: "t" }, fn);
    await expect(
      runner.runTask({
        prompt: "p",
        cwd: "/w",
        model: "m",
        effort: "low",
        allowedTools: [],
        maxTurns: 1,
        maxBudgetUsd: 1,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/F9/);
    expect(state.iterated).toBe(false);
  });

  test("includes ANTHROPIC_API_KEY only when present", () => {
    expect(agentEnv({ ANTHROPIC_API_KEY: "k" })).toMatchObject({ ANTHROPIC_API_KEY: "k" });
    expect("ANTHROPIC_API_KEY" in agentEnv({})).toBe(false);
  });

  test("passes the Claude auth and model selectors an agent needs", () => {
    const env = agentEnv({
      ANTHROPIC_AUTH_TOKEN: "auth",
      ANTHROPIC_BASE_URL: "https://gateway.example",
      CLAUDE_CONFIG_DIR: "/cfg",
      ANTHROPIC_MODEL: "m1",
      ANTHROPIC_SMALL_FAST_MODEL: "m2",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "m3",
    });
    // W2-07: ANTHROPIC_MODEL and ANTHROPIC_SMALL_FAST_MODEL override --model, so they are not passed.
    expect(env).not.toHaveProperty("ANTHROPIC_MODEL");
    expect(env).not.toHaveProperty("ANTHROPIC_SMALL_FAST_MODEL");
    expect(env).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "auth",
      ANTHROPIC_BASE_URL: "https://gateway.example",
      CLAUDE_CONFIG_DIR: "/cfg",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "m3",
    });
  });

  test("passes proxy and CA settings, both cases, proxy credentials included", () => {
    const env = agentEnv({
      HTTPS_PROXY: "http://user:pass@proxy:3128",
      https_proxy: "http://proxy:3128",
      HTTP_PROXY: "http://proxy:3128",
      http_proxy: "http://proxy:3128",
      NO_PROXY: "localhost",
      no_proxy: "localhost",
      NODE_EXTRA_CA_CERTS: "/ca.pem",
      SSL_CERT_FILE: "/ca2.pem",
      SSL_CERT_DIR: "/cas",
    });
    expect(env.HTTPS_PROXY).toBe("http://user:pass@proxy:3128");
    expect(Object.keys(env)).toEqual(
      expect.arrayContaining([
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "NO_PROXY",
        "no_proxy",
        "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
      ]),
    );
  });

  test("passes Bedrock/Vertex region and project selectors; AWS secrets only with Bedrock selected", () => {
    const region = agentEnv({
      CLAUDE_CODE_USE_VERTEX: "1",
      CLOUD_ML_REGION: "us-east5",
      ANTHROPIC_VERTEX_PROJECT_ID: "proj",
      AWS_REGION: "us-east-1",
      AWS_PROFILE: "dev",
    });
    expect(region).toMatchObject({
      CLAUDE_CODE_USE_VERTEX: "1",
      CLOUD_ML_REGION: "us-east5",
      ANTHROPIC_VERTEX_PROJECT_ID: "proj",
      AWS_REGION: "us-east-1",
      AWS_PROFILE: "dev",
    });
    const secrets = {
      AWS_ACCESS_KEY_ID: "id",
      AWS_SECRET_ACCESS_KEY: "sec",
      AWS_SESSION_TOKEN: "tok",
    };
    const notBedrock = agentEnv({ ...secrets, CLAUDE_CODE_USE_BEDROCK: "0" });
    expect("AWS_SECRET_ACCESS_KEY" in notBedrock).toBe(false);
    expect("AWS_ACCESS_KEY_ID" in notBedrock).toBe(false);
    const bedrock = agentEnv({ ...secrets, CLAUDE_CODE_USE_BEDROCK: "1" });
    expect(bedrock).toMatchObject(secrets);
  });

  test("drops SSH, askpass, PAT and unknown token variables; passes CI and XDG_CONFIG_HOME", () => {
    const env = agentEnv({
      SSH_AUTH_SOCK: "/s",
      GIT_ASKPASS: "/a",
      SSH_ASKPASS: "/a2",
      GITHUB_PAT: "pat",
      FOO_TOKEN: "x",
      SHIPWRIGHT_GH_PAT: "y",
      CI: "true",
      XDG_CONFIG_HOME: "/xdg",
    });
    expect(env).toMatchObject({ CI: "true", XDG_CONFIG_HOME: "/xdg" });
    for (const k of [
      "SSH_AUTH_SOCK",
      "GIT_ASKPASS",
      "SSH_ASKPASS",
      "GITHUB_PAT",
      "FOO_TOKEN",
      "SHIPWRIGHT_GH_PAT",
    ]) {
      expect(k in env).toBe(false);
    }
  });
});
