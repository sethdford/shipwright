import { describe, expect, test } from "bun:test";
import { classifyText } from "../src/adapters/agent/agent-failure";
import { CliAgentRunner } from "../src/adapters/agent/cli-agent-runner";
import { parseDaemonConfig } from "../src/contexts/orchestration/domain/daemon-config";
import * as ul from "../src/contexts/orchestration/domain/usage-limit";

const detect = (t: string): { resumeAt: unknown; snippet: string } | null =>
  (ul as any).detectUsageLimit(t);

const LIMITS = [
  "5-hour limit reached – resets 3pm (UTC)",
  "You've hit your weekly limit · resets Dec 25, 12am (UTC)",
  "Claude usage limit reached. Your limit will reset at 3pm",
];

describe("usage limit detection", () => {
  test.each(LIMITS)("AC-1: detects %s", (text) => {
    const d = detect(text);
    expect(d).not.toBeNull();
    expect(d?.snippet).toContain(text.slice(0, 20));
  });

  test.each([
    "Credit balance is too low",
    "API Error: Request rejected (429) · rate limit",
    "API Error: 529 overloaded_error",
    "prompt is too long: context length exceeded",
    "Tests failed: 3 assertions",
    "",
  ])("AC-2: does not treat %p as a usage limit", (text) => {
    expect(detect(text)).toBeNull();
  });

  test("AC-3: extracts the reset time when present, null when absent", () => {
    const withTime = detect("You've hit your weekly limit · resets Dec 25, 12am (UTC)");
    expect(withTime?.resumeAt).not.toBeNull();
    expect(withTime?.resumeAt).not.toBeUndefined();
    const ms = new Date(withTime?.resumeAt as any).getTime();
    const d = new Date(ms);
    expect(d.getUTCMonth()).toBe(11);
    expect(d.getUTCDate()).toBe(25);
    expect(d.getUTCHours()).toBe(0);

    const other = detect("5-hour limit reached – resets 3pm (UTC)");
    const h = new Date(other?.resumeAt as any);
    expect(h.getUTCHours()).toBe(15);

    const none = detect("Claude usage limit reached.");
    expect(none).not.toBeNull();
    expect(none?.resumeAt ?? null).toBeNull();
  });
});

const answering = (result: string) => {
  const run = async () => ({
    exitCode: 1,
    stdout: JSON.stringify({ type: "result", subtype: "success", is_error: true, result }),
    stderr: "",
    timedOut: false,
  });
  return new CliAgentRunner({ run } as any, { PATH: "/usr/bin", HOME: "/home/dev" }).runTask({
    prompt: "p",
    cwd: "/work/repo",
    model: "opus",
    effort: "high",
    allowedTools: ["Read"],
    maxTurns: 5,
    maxBudgetUsd: 1,
    timeoutMs: 10_000,
  } as any);
};

describe("agent failure kinds", () => {
  test.each([
    ["You've hit your weekly limit · resets Dec 25, 12am (UTC)", "usage_limit"],
    ["5-hour limit reached – resets 3pm (UTC)", "usage_limit"],
    ["Credit balance is too low", "auth"],
    ["Invalid API key · Fix external API key", "auth"],
    ["API Error: Request rejected (429) · rate limit", "transient"],
  ])("AC-4: %s is %s", async (msg, kind) => {
    expect(classifyText(msg) as string).toBe(kind);
    const res: any = await answering(msg);
    expect(res.ok).toBe(false);
    expect(res.error.kind).toBe(kind);
    expect(res.error.message).toContain(msg);
  });
});

describe("usage limit config", () => {
  test("AC-5: defaults and overrides", () => {
    const d: any = parseDaemonConfig({});
    expect(d.ok).toBe(true);
    expect(d.value.usageLimitMaxResumes).toBe(20);
    const c: any = parseDaemonConfig({ usage_limit_max_resumes: 3, usage_limit_fallback_s: 900 });
    expect(c.ok).toBe(true);
    expect(c.value.usageLimitMaxResumes).toBe(3);
    expect(c.value.usageLimitFallbackS).toBe(900);
  });
});
