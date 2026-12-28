import { expect, test } from "bun:test";
import type { PipelineIntelligencePort, PipelinePorts } from "../pipeline-ports";
import { atItsPace, stageBill, startFacts } from "./stage-pace";

type Pace = Awaited<ReturnType<NonNullable<PipelineIntelligencePort["stagePace"]>>>;

function source(tookSeconds: number, pace: Pace) {
  let nowMs = 0;
  const asked: number[] = [];
  const lines: string[] = [];
  const intelligence: Partial<PipelineIntelligencePort> = {
    repoName: async () => "acme/calc",
    stagePace: async (_root, _stage, seconds) => {
      asked.push(seconds);
      return pace;
    },
  };
  const ports = { now: () => nowMs, intelligence } as unknown as PipelinePorts;
  const run = async (ok = true) => {
    nowMs += tookSeconds * 1000;
    return { ok };
  };
  return { src: { repoRoot: "/r", ports, emit: (l: string) => lines.push(l) }, run, asked, lines };
}

test("a stage far over its usual time is told to the person and to the journal", async () => {
  const { src, run, lines } = source(720, { level: "critical", usualSeconds: 180 });
  expect((await atItsPace("build", src, run)).slow).toEqual({
    ...{ stage: "build", duration_s: 720, usual_s: 180, level: "critical" },
  });
  expect(lines).toEqual(["  build: 12 min", "  ⚠ Stage build took 12 min; it usually takes 3 min"]);
});

test("nothing is said of a usual, a short, a failed or a first stage", async () => {
  const normal = source(200, { level: "normal", usualSeconds: 180 });
  expect((await atItsPace("build", normal.src, normal.run)).slow).toBeNull();
  const short = source(59, { level: "critical", usualSeconds: 5 });
  expect((await atItsPace("build", short.src, short.run)).slow).toBeNull();
  const failed = source(720, { level: "critical", usualSeconds: 180 });
  const res = await atItsPace("build", failed.src, () => failed.run(false));
  expect(res).toEqual({ result: { ok: false }, slow: null });
  const first = source(720, null);
  expect((await atItsPace("build", first.src, first.run)).slow).toBeNull();
  expect([...short.asked, ...failed.asked]).toEqual([]);
  const lines = [normal, short, failed, first].flatMap((s) => s.lines);
  expect(lines.filter((l) => l.includes("⚠"))).toEqual([]);
});

test("a run starts by naming its repository", async () => {
  const { src } = source(0, null);
  const state = { goal: "Add sub", issueNumber: "7" } as Parameters<typeof startFacts>[1];
  const facts = { template: "standard", goal: "Add sub", issue: "7" };
  expect(await startFacts("standard", state, src)).toEqual({ ...facts, repo: "acme/calc" });
  const bare = { ...src, ports: { ...src.ports, intelligence: undefined } };
  expect(await startFacts("standard", state, bare)).toEqual(facts);
});

test("a stage says what it took and what it cost, also when it failed", () => {
  expect(stageBill("build", 700, { ok: true, value: { costUsd: 1.234 } })).toBe(
    "  build: 12 min, $1.23",
  );
  expect(stageBill("review", 5, { ok: false, error: { usage: { costUsd: 0.5 } } })).toBe(
    "  review: $0.50",
  );
  expect(stageBill("test", 61, { ok: true, value: {} })).toBe("  test: 1 min");
  expect(stageBill("pr", 2, { ok: true })).toBeNull();
});
