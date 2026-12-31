import { describe, expect, test } from "bun:test";
import { fakeAcceptance } from "../../../testing/fake-acceptance";
import { parseAcceptanceMode, resolveAcceptance } from "../domain/acceptance-mode";
import { parsePipelineArgs } from "../domain/pipeline-args";
import { parseTemplateJson } from "../domain/pipeline-template";
import type { PipelineStartOptions, PipelineState } from "../domain/pipeline-types";
import type { AgentCost } from "../loop-ports";
import { prepareAcceptance, runAcceptanceGate } from "./pipeline-stage-acceptance";
import type { StageContext } from "./pipeline-stage-intake";

const STATE = { goal: "Add slugify", issueBody: "Dashes", issueNumber: "7" } as PipelineState;
const LOCKED = {
  status: "locked" as const,
  brief: "ACCEPTANCE TESTS",
  tests: ["t.test.ts"],
  costUsd: 0.2,
};

function ctxWith(
  acceptance: ReturnType<typeof fakeAcceptance>,
  acceptanceMode?: PipelineStartOptions["acceptanceMode"],
) {
  const lines: string[] = [];
  const costs: AgentCost[] = [];
  const ctx = {
    repoRoot: "/repo",
    opts: { model: "opus", acceptanceMode },
    ports: {
      acceptance,
      git: { detectFormatCmd: async () => "" },
      costs: { record: async (c: AgentCost) => void costs.push(c) },
    },
    emit: (l: string) => lines.push(l),
  } as unknown as StageContext;
  return { ctx, lines, costs };
}

function startOptions(
  args: readonly string[],
  env: Record<string, string> = {},
): PipelineStartOptions {
  const r = parsePipelineArgs(["start", "--goal", "x", ...args], env);
  if (!r.ok || r.value.kind !== "start") throw new Error("not a start command");
  return r.value.options;
}

function template(extra: object) {
  const r = parseTemplateJson(JSON.stringify({ name: "t", stages: [], ...extra }));
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe("acceptance mode", () => {
  test("is enforce by default; flag beats env, env beats the template", () => {
    const warn = template({ acceptance: { mode: "warn", command: ["bun", "test", "{file}"] } });
    const mode = (o: PipelineStartOptions, t = warn) => resolveAcceptance(o, t).acceptanceMode;
    expect(mode(startOptions([]), template({}))).toBe("enforce");
    expect(mode(startOptions([]))).toBe("warn");
    expect(mode(startOptions([], { SW_ACCEPTANCE: "off" }))).toBe("off");
    expect(mode(startOptions(["--acceptance", "enforce"], { SW_ACCEPTANCE: "off" }))).toBe(
      "enforce",
    );
    expect(mode(startOptions(["--tdd"]))).toBe("enforce");
    expect(resolveAcceptance(startOptions([]), warn).acceptanceCommand).toEqual([
      "bun",
      "test",
      "{file}",
    ]);
  });

  test("accepts the documented aliases and fails safe on a typo", () => {
    expect(["0", "false", "off"].map(parseAcceptanceMode)).toEqual(["off", "off", "off"]);
    expect(parseAcceptanceMode("advisory")).toBe("warn");
    expect(parseAcceptanceMode("enfroce")).toBe("enforce");
    expect(parseAcceptanceMode("")).toBeUndefined();
  });
});

describe("prepareAcceptance", () => {
  test("hands the builder the locked tests and counts the writer's cost", async () => {
    const acc = fakeAcceptance({ prepared: LOCKED });
    const { ctx, costs } = ctxWith(acc);
    const r = await prepareAcceptance(STATE, ctx, "bun test");
    expect(costs).toMatchObject([{ costUsd: 0.2, issueNumber: "7", model: "opus" }]);
    expect(acc.prepares[0]).toMatchObject({ mode: "enforce", issueNumber: "7", goal: STATE.goal });
    expect(r.ok && r.value.tests).toEqual(["t.test.ts"]);
    expect(r.ok && r.value.usage.costUsd).toBeCloseTo(0.2);
  });

  test("enforce stops the run when nothing was proven red, or when it could not run", async () => {
    for (const prepared of [
      { status: "failed" as const, detail: "already passes" },
      { kind: "failed" as const, message: "already passes" },
    ]) {
      const r = await prepareAcceptance(
        STATE,
        ctxWith(fakeAcceptance({ prepared })).ctx,
        "bun test",
      );
      expect(!r.ok && r.error.message).toContain("already passes");
      const { ctx, lines } = ctxWith(fakeAcceptance({ prepared }), "warn");
      const warned = await prepareAcceptance(STATE, ctx, "bun test");
      expect(warned.ok && warned.value.tests).toEqual([]);
      expect(lines.join("\n")).toContain("already passes");
    }
  });

  test("off, and a project with no test command, never call the writer", async () => {
    const acc = fakeAcceptance({ prepared: LOCKED });
    expect((await prepareAcceptance(STATE, ctxWith(acc, "off").ctx, "bun test")).ok).toBe(true);
    const { ctx, lines } = ctxWith(acc);
    expect((await prepareAcceptance(STATE, ctx, " ")).ok).toBe(true);
    expect(lines.join("\n")).toContain("no test command");
    expect(acc.prepares).toHaveLength(0);
  });
});

describe("runAcceptanceGate", () => {
  test("a failure or a gate that cannot run blocks in enforce and only reports in warn", async () => {
    for (const gate of [
      { status: "failed" as const, detail: "AC-1 red" },
      { kind: "failed" as const, message: "AC-1 red" },
    ]) {
      const blocked = await runAcceptanceGate(
        STATE,
        ctxWith(fakeAcceptance({ gates: [gate] })).ctx,
      );
      expect(!blocked.ok && blocked.error.message).toContain("AC-1 red");
      const { ctx, lines } = ctxWith(fakeAcceptance({ gates: [gate] }), "warn");
      expect((await runAcceptanceGate(STATE, ctx)).ok).toBe(true);
      expect(lines.join("\n")).toContain("AC-1 red");
    }
  });

  test("says when there was nothing to run, and off runs nothing", async () => {
    const { ctx, lines } = ctxWith(fakeAcceptance());
    expect((await runAcceptanceGate(STATE, ctx)).ok).toBe(true);
    expect(lines.join("\n")).toContain("No locked acceptance tests");
    const acc = fakeAcceptance({ gates: [{ status: "failed" }] });
    expect((await runAcceptanceGate(STATE, ctxWith(acc, "off").ctx)).ok).toBe(true);
    expect(acc.gateCalls).toHaveLength(0);
  });
});

test("the writer and the builder both hear what can merge without a person (ADR-0064)", async () => {
  const acc = fakeAcceptance({ prepared: LOCKED });
  const { ctx } = ctxWith(acc);
  const res = await prepareAcceptance(STATE, ctx, "bun test");
  expect(acc.prepares.map((p) => p.maxTestLines)).toEqual([200]);
  expect(res.ok && res.value.brief).toContain("at most 150 lines");
  expect(res.ok && res.value.brief).toContain("src/shared/kernel/");

  const local = fakeAcceptance({ prepared: LOCKED });
  const there = ctxWith(local).ctx;
  const opts = { ...there.opts, noGithub: true };
  const alone = await prepareAcceptance(STATE, { ...there, opts }, "bun test");
  expect(local.prepares.map((p) => p.maxTestLines)).toEqual([0]);
  expect(alone.ok && alone.value.brief).not.toContain("at most 150 lines");
});

describe("the repository's rules for test files (#9280)", () => {
  test("the trusted checkout's check is passed on, so tests are checked before they are locked", async () => {
    const acc = fakeAcceptance({ prepared: LOCKED });
    const { ctx } = ctxWith(acc);
    const roots: string[] = [];
    Object.assign(ctx.ports.git, {
      detectTestRulesCmd: async (cwd: string) => {
        roots.push(cwd);
        return "bun run arch:tests";
      },
    });
    await prepareAcceptance(STATE, ctx, "bun test");
    expect(roots).toEqual(["/repo"]);
    expect(acc.prepares.map((p) => p.rulesCmd)).toEqual(["bun run arch:tests"]);
  });

  test("a repository without such a check passes nothing", async () => {
    const acc = fakeAcceptance({ prepared: LOCKED });
    const { ctx } = ctxWith(acc);
    await prepareAcceptance(STATE, ctx, "bun test");
    Object.assign(ctx.ports.git, { detectTestRulesCmd: async () => "" });
    await prepareAcceptance(STATE, ctx, "bun test");
    expect(acc.prepares.map((p) => "rulesCmd" in p)).toEqual([false, false]);
  });
});
