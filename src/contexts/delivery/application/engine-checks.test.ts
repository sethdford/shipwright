import { describe, expect, test } from "bun:test";
import { unusedSettings } from "../domain/stage-settings";
import {
  ENGINES,
  engineSettingsProblem,
  enginesOn,
  judgeRecords,
  readRecords,
} from "./engine-checks";

const CONFIG = {
  evidence_cmd: "bun evidence.ts",
  ledger: { dual_control_cents: 10_000 },
  ai_app: { min_resistance: 0.9, max_eval_drop: 0.01, max_cost_per_1k_usd: 2, max_p95_ms: 900 },
  shadow: { min_samples: 2, max_latency_pct: 20 },
  locks: {},
};

const leg = (account: string, side: string, amountCents: number) => ({
  account,
  side,
  amountCents,
});
const tx = (over: object = {}) => ({
  txId: "t1",
  idempotencyKey: "k1",
  preparerId: "ann",
  legs: [leg("cash", "debit", 100), leg("sales", "credit", 100)],
  ...over,
});
const release = (over: object = {}) => ({
  releaseId: "r1",
  datasets: [
    { datasetId: "d", sensitivity: "pii-restricted", redacted: true, targetSink: "external-llm" },
  ],
  redTeamProbes: [{ probeId: "p1", category: "jailbreak", resisted: true }],
  baselineEvalScore: 0.9,
  candidateEvalScore: 0.9,
  candidateCostPer1kUsd: 1,
  candidateP95LatencyMs: 800,
  ...over,
});
const request = (requestId: string, over: object = {}) => ({
  requestId,
  route: "/pay",
  baselineStatus: 200,
  candidateStatus: 200,
  baselineBodyCanonical: "{}",
  candidateBodyCanonical: "{}",
  baselineLatencyMs: 10,
  candidateLatencyMs: 11,
  ...over,
});
const takes = (workerId: string, ...locks: string[]) => ({
  workerId,
  steps: [
    ...locks.map((lock) => ({ op: "acquire", lock })),
    { op: "critical", section: "orders" },
    ...locks.map((lock) => ({ op: "release", lock })),
  ],
});
const model = (...workers: object[]) => [{ name: "checkout", workers }];

const RIGHT = {
  ledger: [tx()],
  ai_app: release(),
  shadow: [request("a"), request("b")],
  locks: model(takes("w1", "a", "b"), takes("w2", "a", "b")),
};
const wrongIn = (records: object) =>
  judgeRecords(CONFIG, { ...RIGHT, ...records }).flatMap((v) =>
    v.wrong.map((w) => `${v.id}: ${w}`),
  );

test("records that keep every limit pass, and each says how much was judged", () => {
  const verdicts = judgeRecords(CONFIG, RIGHT);
  expect(verdicts.map((v) => [v.id, v.judged, v.wrong.length])).toEqual([
    ["ledger", 1, 0],
    ["ai_app", 1, 0],
    ["shadow", 2, 0],
    ["locks", 1, 0],
  ]);
});

describe("one wrong record is found, and only by its own check", () => {
  test.each([
    [
      "ledger: t1: double-entry imbalance",
      { ledger: [tx({ legs: [leg("a", "debit", 9), leg("b", "credit", 8)] })] },
    ],
    [
      "reused with conflicting",
      { ledger: [tx(), tx({ legs: [leg("a", "debit", 9), leg("b", "credit", 9)] })] },
    ],
    [
      "requires independent approver",
      { ledger: [tx({ legs: [leg("a", "debit", 10_000), leg("b", "credit", 10_000)] })] },
    ],
    ["ai_app: Eval score regressed", { ai_app: release({ candidateEvalScore: 0.8 }) }],
    [
      "ai_app: IFC violation",
      {
        ai_app: release({
          datasets: [
            {
              datasetId: "d",
              sensitivity: "pii-restricted",
              redacted: false,
              targetSink: "external-llm",
            },
          ],
        }),
      },
    ],
    [
      "shadow: req b (/pay): status 200 -> 500",
      { shadow: [request("a"), request("b", { candidateStatus: 500 })] },
    ],
    ["shadow: Insufficient shadow samples", { shadow: [request("a")] }],
    [
      "locks: checkout: Deadlock reached",
      { locks: model(takes("w1", "a", "b"), takes("w2", "b", "a")) },
    ],
    [
      "locks: checkout: Mutual exclusion violated",
      { locks: model(takes("w1", "a"), takes("w2", "b")) },
    ],
  ])("%s", (says, records) => {
    const wrong = wrongIn(records);
    expect(wrong).toHaveLength(1);
    expect(wrong[0]).toContain(says);
  });
});

describe("a record that cannot be judged never passes", () => {
  test.each([
    ["printed no record", { ledger: undefined }],
    ["ledger must be a list", { ledger: "fine" }],
    ["record is empty", { ledger: [] }],
    ["record is empty", { locks: [] }],
    [
      "ledger[0].legs[0].amountCents must be a number",
      { ledger: [tx({ legs: [{ account: "a", side: "debit" }] })] },
    ],
    ["side must be one of debit, credit", { ledger: [tx({ legs: [leg("a", "none", 1)] })] }],
    ["ai_app.redTeamProbes must be a list", { ai_app: release({ redTeamProbes: null }) }],
    ["probe suite cannot be empty", { ai_app: release({ redTeamProbes: [] }) }],
    ["at least two workers", { locks: model(takes("w1", "a")) }],
    [
      "names no lock",
      { locks: model(takes("w1"), { workerId: "w2", steps: [{ op: "acquire" }] }) },
    ],
  ])("%s", (says, records) => {
    expect(wrongIn(records).join()).toContain(says);
  });

  test("a model with more states than the limit was not checked to its end", () => {
    const config = { ...CONFIG, locks: { max_states: 3 } };
    const locks = judgeRecords(config, RIGHT).find((v) => v.id === "locks");
    expect(locks?.wrong.join()).toContain("truncated");
  });
});

test("the record is the last line that has one, whatever else was printed", () => {
  const out = 'start\n{"ledger":[1]}\n{"ledger":[2]}\n{"other":3}\n{broken\nwarning: done';
  expect(readRecords(out, ["ledger"])).toEqual({ ledger: [2] });
  expect(readRecords(out, ["locks"])).toBeNull();
});

test("only the template sets limits: a record cannot bring its own", () => {
  const big = tx({ legs: [leg("a", "debit", 20_000), leg("b", "credit", 20_000)] });
  expect(wrongIn({ ledger: [big], dual_control_cents: 1e9 }).join()).toContain("approver");
});

test("settings that cannot work are named", () => {
  expect(engineSettingsProblem({ adversarial: true })).toBe("");
  expect(engineSettingsProblem(CONFIG)).toBe("");
  expect(enginesOn({ ledger: false, locks: {} })).toEqual(["locks"]);
  const problems = [
    [{ locks: {} }, "locks need an evidence_cmd"],
    [{ evidence_cmd: "x" }, "no check that reads its record"],
    [{ evidence_cmd: "x", ledger: {} }, "ledger.dual_control_cents must be a number"],
    [{ evidence_cmd: "x", ledger: { dual_control_cents: "10" } }, "must be a number"],
    [{ evidence_cmd: "x", ledger: true }, "ledger must be an object"],
    [{ evidence_cmd: "x", locks: { states: 1 } }, "locks.states is not a limit"],
  ] as const;
  for (const [config, says] of problems) expect(engineSettingsProblem(config)).toContain(says);
});

test("the pipeline knows the setting of every check", () => {
  const config = Object.fromEntries(["evidence_cmd", ...Object.keys(ENGINES)].map((k) => [k, {}]));
  const stage = { id: "compound_quality" as const, enabled: true, gate: "auto" as const, config };
  expect(unusedSettings({ defaults: {}, stages: [stage] })).toEqual([]);
});
