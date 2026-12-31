import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/** ADR-0096: each step only helps in its place, and nothing else would notice when it moves. */
test("a run on GitHub loads lessons before it starts and saves them before the state is pushed", () => {
  const text = readFileSync(".github/workflows/shipwright-pipeline.yml", "utf8");
  const steps = [
    "state-sync.sh restore ledger lessons",
    // Taking up an earlier run replaces the database that the lessons go into.
    '"$WAITING_RUN" restore "$RUNNER_TEMP/earlier-run" failed',
    'shipwright memory lessons load "$HOME/.shipwright/lessons"',
    'shipwright pipeline "$VERB"',
    'shipwright memory lessons save "$HOME/.shipwright/lessons"',
    "state-sync.sh persist pipeline ledger lessons",
  ].map((s) => text.indexOf(s));
  expect(steps).not.toContain(-1);
  expect(steps).toEqual([...steps].sort((a, b) => a - b));
});
