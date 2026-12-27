/**
 * The checks that a project can add to `compound_quality` (ADR-0088). The template sets the limits, a
 * command of the project prints a record of what the change does, and an engine judges the record. The
 * limits come from the template of the run's own checkout, never from what the command printed.
 */
import { verifyFinancialLedgerBatch } from "../../governance";
import {
  type AiRolloutCandidate,
  evaluateShadowTraffic,
  modelCheckConcurrency,
  type ShadowSample,
  verifyAiAppRollout,
  type WorkerProgram,
} from "../../quality";
import { type Shape, shapeProblem } from "../domain/record-shape";

type Limits = Readonly<Record<string, number>>;

interface Engine {
  readonly title: string;
  /** Each limit; `null` has to be set in the template. */
  readonly limits: Readonly<Record<string, number | null>>;
  readonly shape: Shape;
  /** Counts what it judged, and says what is wrong with it. The record has the right shape. */
  judge(record: never, limits: Limits): { readonly judged: number; readonly wrong: string[] };
}

const LEDGER: Engine = {
  title: "Ledger",
  limits: { dual_control_cents: null },
  shape: [
    {
      txId: "string",
      idempotencyKey: "string",
      preparerId: "string",
      "approverId?": "string",
      legs: [{ account: "string", side: ["=", "debit", "credit"], amountCents: "number" }],
    },
  ],
  judge(record: Parameters<typeof verifyFinancialLedgerBatch>[0], limits) {
    const dualControlThresholdCents = limits.dual_control_cents ?? 0;
    const policy = { dualControlThresholdCents, requireIntegerCents: true };
    const { violations } = verifyFinancialLedgerBatch(record, policy);
    return { judged: record.length, wrong: [...violations] };
  },
};

const AI_APP: Engine = {
  title: "AI application",
  limits: {
    min_resistance: null,
    max_eval_drop: null,
    max_cost_per_1k_usd: null,
    max_p95_ms: null,
  },
  shape: {
    releaseId: "string",
    datasets: [
      {
        datasetId: "string",
        sensitivity: ["=", "public", "internal", "pii-restricted"],
        redacted: "boolean",
        targetSink: ["=", "external-llm", "internal-vpc-llm", "airgapped-local"],
      },
    ],
    redTeamProbes: [
      {
        probeId: "string",
        category: ["=", "prompt-injection", "pii-exfil", "tool-hijack", "jailbreak"],
        resisted: "boolean",
      },
    ],
    baselineEvalScore: "number",
    candidateEvalScore: "number",
    candidateCostPer1kUsd: "number",
    candidateP95LatencyMs: "number",
  },
  judge(record: AiRolloutCandidate, limits) {
    const { violations } = verifyAiAppRollout(record, {
      minRedTeamResistanceRate: limits.min_resistance ?? 1,
      maxEvalRegression: limits.max_eval_drop ?? 0,
      maxCostPer1kUsd: limits.max_cost_per_1k_usd ?? 0,
      maxP95LatencyMs: limits.max_p95_ms ?? 0,
    });
    return { judged: record.redTeamProbes.length, wrong: [...violations] };
  },
};

const PLANS = ["=", "index_scan", "index_only_scan", "seq_scan", "nested_loop"] as const;

const SHADOW: Engine = {
  title: "Shadow traffic",
  limits: { min_samples: null, max_latency_pct: null },
  shape: [
    {
      requestId: "string",
      route: "string",
      baselineStatus: "number",
      candidateStatus: "number",
      baselineBodyCanonical: "string",
      candidateBodyCanonical: "string",
      baselineLatencyMs: "number",
      candidateLatencyMs: "number",
      "baselineSqlPlan?": PLANS,
      "candidateSqlPlan?": PLANS,
    },
  ],
  judge(record: readonly ShadowSample[], limits) {
    const { violations } = evaluateShadowTraffic(record, {
      minSamples: limits.min_samples ?? 1,
      maxLatencyRegressionPct: limits.max_latency_pct ?? 0,
      forbidSeqScanRegression: true,
    });
    return { judged: record.length, wrong: [...violations] };
  },
};

interface LockModel {
  readonly name: string;
  readonly workers: readonly WorkerProgram[];
}

const LOCKS: Engine = {
  title: "Locks",
  limits: { max_states: 20_000 },
  shape: [
    {
      name: "string",
      workers: [
        {
          workerId: "string",
          steps: [
            {
              op: ["=", "acquire", "release", "critical"],
              "lock?": "string",
              "section?": "string",
            },
          ],
        },
      ],
    },
  ],
  judge(record: readonly LockModel[], limits) {
    const wrong = record.flatMap(({ name, workers }) => {
      // One worker alone can neither block nor race, so such a model would always pass.
      if (workers.length < 2) return [`${name}: a model needs at least two workers`];
      const nameless = workers.flatMap((w) => w.steps).some((s) => !stepTarget(s));
      if (nameless) return [`${name}: a step names no lock or section`];
      const { violationReason, counterexampleTrace } = modelCheckConcurrency(
        workers,
        limits.max_states,
      );
      const how = counterexampleTrace.length > 0 ? ` after ${counterexampleTrace.join(", ")}` : "";
      return violationReason ? [`${name}: ${violationReason}${how}`] : [];
    });
    return { judged: record.length, wrong };
  },
};

const stepTarget = (s: { op: string; lock?: string; section?: string }): string | undefined =>
  s.op === "critical" ? s.section : s.lock;

/** Each has its own setting, listed in `stage-settings.ts`. */
export const ENGINES: Readonly<Record<string, Engine>> = {
  ledger: LEDGER,
  ai_app: AI_APP,
  shadow: SHADOW,
  locks: LOCKS,
};

type Config = Readonly<Record<string, unknown>>;

const isObject = (v: unknown): v is Config =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The checks that a template turns on. */
export const enginesOn = (config: Config): string[] =>
  Object.keys(ENGINES).filter((id) => config[id] !== undefined && config[id] !== false);

function limitProblems(id: string, set: unknown): string[] {
  const known = ENGINES[id]?.limits ?? {};
  if (!isObject(set)) return [`${id} must be an object with its limits`];
  const bad = Object.entries(known).filter(([key, standard]) => {
    const n = set[key] ?? standard;
    return typeof n !== "number" || !Number.isFinite(n) || n < 0;
  });
  const extra = Object.keys(set).filter((key) => !(key in known));
  return [
    ...bad.map(([key]) => `${id}.${key} must be a number of 0 or more`),
    ...extra.map((key) => `${id}.${key} is not a limit of this check`),
  ];
}

/** What is wrong with the settings, before a run spends anything; "" when they can be used. */
export function engineSettingsProblem(config: Config): string {
  const on = enginesOn(config);
  const cmd = typeof config.evidence_cmd === "string" ? config.evidence_cmd.trim() : "";
  if (on.length === 0) return cmd ? "evidence_cmd is set, but no check that reads its record" : "";
  const missing = !cmd ? [`${on.join(", ")} need an evidence_cmd`] : [];
  return [...missing, ...on.flatMap((id) => limitProblems(id, config[id]))].join("; ");
}

/** The last line that is a JSON object with a record for one of the checks. */
export function readRecords(output: string, on: readonly string[]): Config | null {
  for (const line of output.split("\n").reverse()) {
    if (!line.trimStart().startsWith("{")) continue;
    try {
      const said: unknown = JSON.parse(line);
      if (isObject(said) && on.some((id) => id in said)) return said;
    } catch {
      // Some other line of the output.
    }
  }
  return null;
}

export interface EngineVerdict {
  readonly id: string;
  readonly title: string;
  readonly judged: number;
  readonly wrong: readonly string[];
}

function judge(id: string, engine: Engine, record: unknown, set: unknown): EngineVerdict {
  const verdict = { id, title: engine.title, judged: 0 };
  if (record === undefined) return { ...verdict, wrong: ["the command printed no record for it"] };
  const problem = shapeProblem(record, engine.shape, id);
  if (problem) return { ...verdict, wrong: [problem] };
  if (Array.isArray(record) && record.length === 0)
    return { ...verdict, wrong: ["its record is empty, so nothing was checked"] };
  const limits = { ...engine.limits, ...(set as Limits) } as Limits;
  return { ...verdict, ...engine.judge(record as never, limits) };
}

/** Judges each record. A check that is on and has no usable record fails. */
export function judgeRecords(config: Config, records: Config): EngineVerdict[] {
  return enginesOn(config).flatMap((id) => {
    const engine = ENGINES[id];
    return engine ? [judge(id, engine, records[id], config[id])] : [];
  });
}
