import { expect, test } from "bun:test";
import { fakeCritic, fakeVerifierPorts } from "../../../testing/fake-verifier";
import { scoreChange } from "./verifier-score";

const NOW = Date.UTC(2026, 10, 26);

test("verify score logs its signals and the critic's chance under the current branch", async () => {
  const critic = fakeCritic({ checks: [], mergeProbability: 0.7 });
  const ports = fakeVerifierPorts({ now: NOW, agent: critic, branch: "ci/issue-9" });
  const r = await scoreChange(ports, {
    baseRef: "origin/main",
    title: "fix: x",
    body: "",
    mode: "advisory",
    signals: { ownTestsPass: true, crossPassRate: null, rubricScore: null },
    critic: { model: "sonnet", budgetUsd: 0.5 },
  });
  if (!r.ok) throw new Error(r.error.message);
  expect(ports.logged).toHaveLength(1);
  expect(ports.logged[0]).toMatchObject({
    atMs: NOW,
    branch: "ci/issue-9",
    signals: { ownTestsPass: true, criticProbability: 0.7 },
  });
});
