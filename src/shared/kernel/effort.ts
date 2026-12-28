import { err, ok, type Result } from "./result";

/** The effort levels a person can give `shipwright loop` and `shipwright fix`. */
export const LOOP_EFFORTS = ["low", "medium", "high", "xhigh"] as const;

export type LoopEffort = (typeof LOOP_EFFORTS)[number];

export function parseLoopEffort(value: string): Result<LoopEffort, string> {
  const effort = LOOP_EFFORTS.find((e) => e === value);
  return effort
    ? ok(effort)
    : err(`--effort must be one of: ${LOOP_EFFORTS.join(", ")} (got: ${value})`);
}
