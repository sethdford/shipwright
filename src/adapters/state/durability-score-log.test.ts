import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { NO_SIGNALS, type ScoreRecord } from "../../contexts/quality";
import { createTestEnv, type TestEnv } from "../../testing/test-env";
import { SqliteDurability } from "../durability/sqlite";
import { DurabilityScoreLog, VERIFIER_SCORES_RUN_ID } from "./durability-score-log";
import { appendStateEntry } from "./state-lease";

let env: TestEnv | undefined;
afterEach(() => env?.cleanup());

const rec: ScoreRecord = {
  atMs: 1,
  branch: "ci/issue-1",
  headSha: "abc1234",
  probability: 0.4,
  signals: { ...NO_SIGNALS, criticProbability: 0.3 },
};

test("appends score records and reads them back; an empty log is empty", async () => {
  env = createTestEnv();
  const dbPath = join(env.stateDir, "durability.db");
  {
    using durability = SqliteDurability.open(dbPath);
    const log = new DurabilityScoreLog(durability);
    expect(await log.all()).toEqual({ ok: true, value: [] });
    expect((await log.append(rec)).ok).toBe(true);
    expect((await log.append({ ...rec, atMs: 2 })).ok).toBe(true);
  }
  {
    using durability = SqliteDurability.open(dbPath);
    const r = await new DurabilityScoreLog(durability).all();
    expect(r.ok && r.value.map((x) => x.atMs)).toEqual([1, 2]);
  }
});

test("an invalid score entry fails the read with its sequence number", async () => {
  env = createTestEnv();
  using durability = SqliteDurability.open(join(env.stateDir, "durability.db"));
  const log = new DurabilityScoreLog(durability);
  await log.append(rec);
  await appendStateEntry(
    durability,
    VERIFIER_SCORES_RUN_ID,
    "verifier.score",
    "2026-11-26T00:00Z",
    {
      atMs: "x",
    },
  );
  const r = await log.all();
  expect(r.ok).toBe(false);
  expect(!r.ok && r.error.message).toContain(`${VERIFIER_SCORES_RUN_ID}#2`);
});
