import { expect, test } from "bun:test";
import { fakeCritic, fakeVerifierPorts } from "../../../testing/fake-verifier";
import type { FileChange } from "../domain/change-features";
import { type ScoreRequest, scoreCandidate, scoreChange } from "./verifier-score";

const f = (path: string, additions = 20, deletions = 2): FileChange => ({
  path,
  additions,
  deletions,
});

const req = (over: Partial<ScoreRequest> = {}): ScoreRequest => ({
  baseRef: "origin/main",
  title: "fix(loop): reuse the session (#12)",
  body: "",
  mode: "enforce",
  signals: { ownTestsPass: true, crossPassRate: null, rubricScore: null },
  critic: null,
  ...over,
});

test("scores a clean change with the prior when nothing was trained", async () => {
  const local = { files: [f("scripts/sw-loop.sh"), f("scripts/sw-loop-test.sh")], patch: "diff" };
  const r = await scoreChange(fakeVerifierPorts({ local }), req());
  if (!r.ok) throw new Error(r.error.message);
  expect(r.value.model).toBe("prior");
  expect(r.value.probability).toBeGreaterThan(0.6);
  expect(r.value.decision.verdict).toBe("pass");
  expect(r.value.costUsd).toBe(0);
});

test("blocks a run-output diff in enforce mode, and names the drivers", async () => {
  const local = { files: [f(".claude/loop-state.md", 400)], patch: "" };
  const r = await scoreChange(fakeVerifierPorts({ local }), req());
  if (!r.ok) throw new Error(r.error.message);
  expect(r.value.decision.verdict).toBe("block");
  expect(r.value.drivers.map((d) => d.feature)).toContain("noChange");
});

test("the critic is one feature: its probability and concerns are reported and it is paid for", async () => {
  const agent = fakeCritic({
    checks: [{ id: "tests", verdict: "concern", note: "no test covers the new flag" }],
    mergeProbability: 0.1,
  });
  const local = { files: [f("src/a.ts")], patch: "+a" };
  const ports = fakeVerifierPorts({ local, agent });
  const r = await scoreChange(ports, req({ critic: { model: "sonnet", budgetUsd: 0.5 } }));
  if (!r.ok) throw new Error(r.error.message);
  expect(r.value.critic).toEqual({
    probability: 0.1,
    concerns: ["tests: no test covers the new flag"],
  });
  expect(r.value.features.critic).toBeLessThan(0);
  expect(r.value.costUsd).toBeCloseTo(0.04);
  expect(agent.requests[0]?.data).toContain("+a");
  expect(agent.requests[0]?.instructions).not.toContain("+a");
});

test("the critic gets the repository model's impact section as data, before the diff", async () => {
  const agent = fakeCritic({ checks: [], mergeProbability: 0.6 });
  const ports = fakeVerifierPorts({ local: { files: [f("src/a.ts")], patch: "+a" }, agent });
  const impact = "## Change impact (repository model)\n- src/a.ts\n    imported by: src/b.ts";
  await scoreChange(ports, req({ critic: { model: "sonnet", budgetUsd: 0.5, impact } }));
  const data = agent.requests[0]?.data ?? "";
  expect(data).toContain("imported by: src/b.ts");
  expect(data.indexOf("Change impact")).toBeLessThan(data.indexOf("## Diff"));
});

test("a failing critic is a note, not an error", async () => {
  const r = await scoreChange(
    fakeVerifierPorts(),
    req({ critic: { model: "sonnet", budgetUsd: 0.5 } }),
  );
  expect(r.ok && r.value.notes).toEqual(["critic: timeout"]);
});

test("scoreCandidate scores a change in hand (the tournament's path) with no git", async () => {
  const r = await scoreCandidate(fakeVerifierPorts(), {
    ...req({ signals: { ownTestsPass: true, crossPassRate: 1, rubricScore: 0.9 } }),
    files: [f("src/a.ts"), f("src/a.test.ts")],
    patch: "",
  });
  expect(r.features.cross).toBe(0.5);
  expect(r.probability).toBeGreaterThan(0.8);
});
