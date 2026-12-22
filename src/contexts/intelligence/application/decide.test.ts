import { describe, expect, test } from "bun:test";
import { fakeWorkspace } from "../../../testing/fake-workspace";
import { runDecide } from "./decide";

const PENDING = "/home/.shipwright/signals/pending.jsonl";
const DAY = 86_400_000;
const logOf = (at: number) =>
  `/home/.shipwright/decisions/daily-log-${new Date(at).toISOString().slice(0, 10)}.jsonl`;
const candidates = [
  {
    id: "a",
    signal: "deps",
    category: "deps_patch",
    title: "Bump x",
    risk_score: 10,
    confidence: 1,
  },
  { id: "b", signal: "user", category: "new_feature", title: "Add y", risk_score: 20 },
  { id: "c", signal: "cov", category: "test_coverage", title: "Test z", risk_score: 20 },
];

function world(files: Record<string, string> = {}) {
  const w = fakeWorkspace({ files });
  return { ...w, run: (...args: string[]) => runDecide(args, w.ws, w.io) };
}
const withSignals = (more: Record<string, string> = {}) =>
  world({
    [PENDING]: `${candidates.map((c) => JSON.stringify(c)).join("\n")}\nnot json\n\n`,
    ...more,
  });

describe("decide", () => {
  test("a dry run shows the decisions and writes nothing", async () => {
    const w = withSignals();
    expect(await w.run("run", "--dry-run")).toBe(0);
    const said = w.output();
    expect(said).toContain("[AUTO] (95) deps/deps_patch: Bump x");
    expect(said).toContain("[DRAFT]");
    expect(said).toContain("[PROPOSE]");
    expect(w.files.size).toBe(1);
  });

  test("each candidate is decided once, and it says that no issue was created", async () => {
    const w = withSignals();
    await w.run("run");
    expect(w.output()).toContain("No issue was created on GitHub");
    await w.run("run");
    expect(w.output()).toContain("3 of them had been decided before");
    await w.run("status");
    expect(w.output()).toContain("Decisions today: 3");
    await w.run("log");
    expect(w.output()).toContain("[AUTO] Bump x (approved)");
  });

  test("the log goes back as many days as asked", async () => {
    const old = logOf(Date.now() - 3 * DAY);
    const w = withSignals({ [old]: '{"id":"a","title":"Old one"}\nbroken line\n' });
    await w.run("log");
    expect(w.output()).toContain("no entries");
    await w.run("log", "--days", "7");
    const said = w.output();
    expect(said).toContain("[PROPOSE] Old one (-)");
    expect(said).toContain("broken line");
    await w.run("run");
    expect(w.output()).toContain("1 of them had been decided before");
    for (const bad of [["--days"], ["--days", "0"], ["--days", "x"]]) {
      expect(await w.run("log", ...bad)).toBe(1);
    }
  });

  test("halt stops every run until resume", async () => {
    const w = withSignals();
    await w.run("halt");
    expect(await w.run("run")).toBe(1);
    await w.run("status");
    expect(w.output()).toContain("Status: halted");
    await w.run("resume");
    expect(await w.run("run")).toBe(0);
  });

  test("candidates, tiers, help and an unknown word", async () => {
    const w = withSignals();
    await w.run("candidates");
    expect(w.output()).toContain("[user] Add y (new_feature)");
    await w.run("tiers");
    expect(w.output()).toContain("auto | propose | draft");
    const own = world({ "/repo/config/decision-tiers.json": '{"mine":1}\n' });
    await own.run("tiers");
    expect(own.output()).toBe('{"mine":1}');
    await own.run("candidates");
    expect(own.output()).toBe("No pending candidates.");
    expect(await w.run()).toBe(0);
    expect(w.output()).toContain("Usage:");
    expect(await w.run("guess")).toBe(1);
  });
});
