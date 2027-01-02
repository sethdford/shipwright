import { err, ok, type Result } from "../../../shared/kernel/result";

/** The number a plain decimal of 0 or more spells, and NaN for anything else. */
export function parseNonNegNumber(raw: string | undefined): number {
  if (!raw || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw.trim())) return Number.NaN;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : Number.NaN;
}

/** The arguments of `cost record-outcome`. A bad cost or result is refused, never guessed. */
export function parseOutcomeArgs(rest: readonly string[]): Result<
  {
    readonly pipelineId: string;
    readonly costUsd: number;
    readonly success: boolean;
    readonly model: string;
    readonly template: string;
  },
  string
> {
  const costUsd = parseNonNegNumber(rest[1]);
  if (Number.isNaN(costUsd)) {
    return err(`Invalid cost: '${rest[1] ?? ""}' (must be a number of US dollars, 0 or more)`);
  }
  const success = rest[2];
  if (success !== "true" && success !== "false") {
    return err(`Invalid success: '${success ?? ""}' (must be true or false)`);
  }
  return ok({
    pipelineId: rest[0] || "unknown",
    costUsd,
    success: success === "true",
    model: rest[3] || "sonnet",
    template: rest[4] || "standard",
  });
}
