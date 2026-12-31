/**
 * A trial of one other model for one stage (ADR-0100). A person starts it by committing
 * `.shipwright/trial.json`; `optimize propose` writes that file. Every second run then uses the other
 * model, so that the two sides differ in nothing else. Pure (F1).
 */
import { fnv1a } from "./fnv";
import { err, ok, type Result } from "./result";

export const TRIAL_FILE = ".shipwright/trial.json";
/** Only stages that make something. What checks the work never changes for a trial. */
export const TRIAL_STAGES = ["plan", "design", "build", "steward"] as const;
export const TRIAL_MODELS = ["haiku", "sonnet", "opus"] as const;
/** Fewer runs on each side cannot tell a real difference from luck. */
export const TRIAL_MIN_RUNS = 20;

/** A cheaper model may ship this much less often at the lower end of the 95% interval, and no more. */
export const WORSE_BY_AT_MOST = 0.2;

export interface ModelTrial {
  readonly id: string;
  readonly stage: (typeof TRIAL_STAGES)[number];
  readonly model: (typeof TRIAL_MODELS)[number];
  /** How many runs each side gets before anybody reads the result. */
  readonly runs: number;
}

export type TrialArm = "other" | "usual";

const oneOf = <T extends string>(all: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (all as readonly string[]).includes(v);

export function parseTrial(text: string): Result<ModelTrial, string> {
  let raw: Readonly<Record<string, unknown>> | null;
  try {
    raw = JSON.parse(text) as Readonly<Record<string, unknown>> | null;
  } catch {
    return err(`${TRIAL_FILE} is not valid JSON`);
  }
  const { id, stage, model, runs } = raw ?? {};
  if (typeof id !== "string" || !/^[a-z0-9-]{1,60}$/.test(id)) {
    return err(`${TRIAL_FILE}: id must be small letters, digits and dashes`);
  }
  if (!oneOf(TRIAL_STAGES, stage)) {
    return err(`${TRIAL_FILE}: stage must be one of ${TRIAL_STAGES.join(", ")}`);
  }
  if (!oneOf(TRIAL_MODELS, model)) {
    return err(`${TRIAL_FILE}: model must be one of ${TRIAL_MODELS.join(", ")}`);
  }
  if (typeof runs !== "number" || !Number.isInteger(runs) || runs < TRIAL_MIN_RUNS) {
    return err(`${TRIAL_FILE}: runs must be a whole number from ${TRIAL_MIN_RUNS} up`);
  }
  return ok({ id, stage, model, runs });
}

/**
 * The side of a run depends only on its id, so nothing about the issue can choose it. It takes a high
 * bit of the hash: the lowest one would put a run on the same side in every trial.
 */
export const armOf = (trial: ModelTrial, runId: string): TrialArm =>
  Number.parseInt(fnv1a(`model-trial:${trial.id}:${runId}`), 16) & 0x100000 ? "other" : "usual";
